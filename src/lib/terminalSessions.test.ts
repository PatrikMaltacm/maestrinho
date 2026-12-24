import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RESIZE_DEBOUNCE_MS,
  RESUME_FALLBACK_NOTICE,
  RESUME_FAST_EXIT_MS,
  TerminalSessionManager,
  type TerminalPtyApi,
} from './terminalSessions';
import type { PtyFrame } from './ptyClient';

function createMockTerminal() {
  const written: Array<string | Uint8Array> = [];
  let dataListener: ((data: string) => void) | null = null;
  const terminal = {
    cols: 80,
    rows: 24,
    open: vi.fn((parent: HTMLElement) => {
      const el = document.createElement('div');
      el.className = 'xterm-mock';
      parent.appendChild(el);
    }),
    write: vi.fn((data: string | Uint8Array) => {
      written.push(data);
    }),
    resize: vi.fn((cols: number, rows: number) => {
      terminal.cols = cols;
      terminal.rows = rows;
    }),
    refresh: vi.fn(),
    reset: vi.fn(),
    clear: vi.fn(),
    focus: vi.fn(),
    onData: vi.fn((listener: (data: string) => void) => {
      dataListener = listener;
      return { dispose: vi.fn() };
    }),
    dispose: vi.fn(),
    loadAddon: vi.fn(),
  };
  const fitAddon = { fit: vi.fn(), dispose: vi.fn() };
  return {
    terminal,
    fitAddon,
    written,
    emitInput: (text: string) => dataListener?.(text),
  };
}

describe('TerminalSessionManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('mantem sessao viva, encaminha frames raw/exit e faz debounce de resize', async () => {
    vi.useFakeTimers();
    const capture: { handler: ((frame: PtyFrame) => void) | null } = {
      handler: null,
    };
    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn(async (_req, onFrame) => {
        capture.handler = onFrame;
        return {
          id: 'pty-1',
          floorId: 'floor-ground',
          backend: 'local',
          pid: 10,
          cols: 80,
          rows: 24,
        };
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const mockTerm = createMockTerminal();
    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => mockTerm,
      resizeDebounceMs: RESIZE_DEBOUNCE_MS,
    });

    await manager.ensureStarted('node-1', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
      cols: 80,
      rows: 24,
    }));

    expect(mockTerm.terminal.open).not.toHaveBeenCalled();
    const container = document.createElement('div');
    document.body.appendChild(container);
    manager.attach('node-1', 'floor-ground', container);
    expect(mockTerm.terminal.open).toHaveBeenCalledTimes(1);

    expect(ptyApi.spawn).toHaveBeenCalledTimes(1);
    const bytes = new Uint8Array([0x6f, 0x6b]);
    capture.handler?.({ type: 'data', bytes });
    expect(mockTerm.terminal.write).toHaveBeenCalledWith(bytes);

    mockTerm.emitInput('ls\r');
    expect(ptyApi.write).toHaveBeenCalledWith('pty-1', 'ls\r');

    // Invalid or unchanged sizes are ignored.
    manager.scheduleResize('node-1', 0, 24);
    manager.scheduleResize('node-1', 80, 24);
    // Rapid resizes coalesce into a single lockstep terminal + PTY resize call.
    manager.scheduleResize('node-1', 100, 30);
    manager.scheduleResize('node-1', 120, 40);
    expect(ptyApi.resize).not.toHaveBeenCalled();
    expect(mockTerm.terminal.resize).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RESIZE_DEBOUNCE_MS);
    expect(mockTerm.terminal.resize).toHaveBeenCalledTimes(1);
    expect(mockTerm.terminal.resize).toHaveBeenCalledWith(120, 40);
    expect(ptyApi.resize).toHaveBeenCalledTimes(1);
    expect(ptyApi.resize).toHaveBeenCalledWith('pty-1', 120, 40);
    expect(mockTerm.terminal.refresh).toHaveBeenCalledWith(0, 39);

    // Simulating culling/Lift detach keeps PTY alive (kill not called).
    const session = manager.get('node-1');
    session?.host.remove();
    expect(ptyApi.kill).not.toHaveBeenCalled();

    // Exit frame marks session exited.
    capture.handler?.({ type: 'exit', event: { exitCode: 0, signal: null } });
    expect(manager.get('node-1')?.status).toBe('exited');

    manager.destroyAll();
    container.remove();
    expect(mockTerm.terminal.dispose).toHaveBeenCalledTimes(1);
  });

  it('encerra sessoes apenas do Floor removido e mata spawn em voo se no for removido', async () => {
    type SpawnResponse = Awaited<ReturnType<TerminalPtyApi['spawn']>>;
    const inflightRef: { resolve: ((value: SpawnResponse) => void) | null } = {
      resolve: null,
    };
    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn(
        (req): Promise<SpawnResponse> =>
          new Promise<SpawnResponse>((resolve) => {
            if (req.floorId === 'floor-b') {
              inflightRef.resolve = resolve;
              return;
            }
            resolve({
              id: `pty-${req.floorId}`,
              floorId: req.floorId,
              backend: 'local',
              pid: 1,
              cols: 80,
              rows: 24,
            });
          }),
      ),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };

    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => createMockTerminal(),
    });

    await manager.ensureStarted('n-a', 'floor-a', async () => ({
      floorId: 'floor-a',
      cwd: 'D:\\A',
    }));
    const inflight = manager.ensureStarted('n-b', 'floor-b', async () => ({
      floorId: 'floor-b',
      cwd: 'D:\\B',
    }));
    // Let buildRequest resolve so ptyApi.spawn is genuinely in-flight.
    await Promise.resolve();

    manager.destroyFloorSessions('floor-a');
    expect(ptyApi.kill).toHaveBeenCalledWith('pty-floor-a');
    expect(manager.get('n-b')).toBeDefined();

    // Remove n-b while spawn is still pending; resolving spawn must immediately kill orphan PTY.
    manager.destroySession('n-b');
    inflightRef.resolve?.({
      id: 'pty-orphan',
      floorId: 'floor-b',
      backend: 'local',
      pid: 99,
      cols: 80,
      rows: 24,
    });
    await inflight;
    expect(ptyApi.kill).toHaveBeenCalledWith('pty-orphan');
  });

  it('mata PTY stale e ignora onFrame antigo quando restartWithRequest concorre com spawn em voo', async () => {
    type SpawnResponse = Awaited<ReturnType<TerminalPtyApi['spawn']>>;
    const stale: {
      resolve: ((value: SpawnResponse) => void) | null;
      onFrame: ((frame: PtyFrame) => void) | null;
    } = { resolve: null, onFrame: null };
    let callIndex = 0;

    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn((_req, onFrame): Promise<SpawnResponse> => {
        callIndex += 1;
        if (callIndex === 1) {
          stale.onFrame = onFrame;
          return new Promise<SpawnResponse>((resolve) => {
            stale.resolve = resolve;
          });
        }
        return Promise.resolve({
          id: 'pty-fresh',
          floorId: 'floor-ground',
          backend: 'local',
          pid: 202,
          cols: 80,
          rows: 24,
        });
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };

    const mockTerm = createMockTerminal();
    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => mockTerm,
    });

    const firstStart = manager.ensureStarted('n-race', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
    }));
    await Promise.resolve();

    await manager.restartWithRequest('n-race', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
      args: ['login'],
    }));
    expect(manager.get('n-race')?.sessionId).toBe('pty-fresh');
    expect(manager.get('n-race')?.status).toBe('running');

    stale.resolve?.({
      id: 'pty-stale',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 101,
      cols: 80,
      rows: 24,
    });
    await firstStart;

    expect(ptyApi.kill).toHaveBeenCalledWith('pty-stale');
    expect(manager.get('n-race')?.sessionId).toBe('pty-fresh');

    // Old frame callback must not write bytes or overwrite running status.
    mockTerm.terminal.write.mockClear();
    stale.onFrame?.({ type: 'data', bytes: new Uint8Array([0x58]) });
    stale.onFrame?.({ type: 'exit', event: { exitCode: 1, signal: null } });
    expect(mockTerm.terminal.write).not.toHaveBeenCalled();
    expect(manager.get('n-race')?.status).toBe('running');
  });

  it('enfileira respostas precoces (DSR) durante starting e descarta se reiniciar/destruir', async () => {
    type SpawnResponse = Awaited<ReturnType<TerminalPtyApi['spawn']>>;
    const pending: Array<{
      resolve: (value: SpawnResponse) => void;
      onFrame: (frame: PtyFrame) => void;
    }> = [];

    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn((_req, onFrame): Promise<SpawnResponse> => {
        return new Promise<SpawnResponse>((resolve) => {
          pending.push({ resolve, onFrame });
        });
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };

    const mockTerm = createMockTerminal();
    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => mockTerm,
    });

    // Case 1: early DSR reply arrives before spawn resolves -> flushed in order on running.
    const start1 = manager.ensureStarted('n-dsr', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
    }));
    await Promise.resolve();

    pending[0]?.onFrame({
      type: 'data',
      bytes: new TextEncoder().encode('\x1b[6n'),
    });
    mockTerm.emitInput('\x1b[1;1R');
    mockTerm.emitInput('echo hi\r');
    expect(ptyApi.write).not.toHaveBeenCalled();

    pending[0]?.resolve({
      id: 'pty-dsr',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 301,
      cols: 80,
      rows: 24,
    });
    await start1;

    expect(ptyApi.write).toHaveBeenNthCalledWith(1, 'pty-dsr', '\x1b[1;1R');
    expect(ptyApi.write).toHaveBeenNthCalledWith(2, 'pty-dsr', 'echo hi\r');

    // Case 2: restart clears queued input from stale spawn.
    const mockTerm2 = createMockTerminal();
    const ptyApi2: TerminalPtyApi = {
      spawn: vi.fn(
        (): Promise<SpawnResponse> =>
          new Promise<SpawnResponse>((resolve) => {
            pending.push({ resolve, onFrame: () => undefined });
          }),
      ),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const manager2 = new TerminalSessionManager({
      ptyApi: ptyApi2,
      createTerminal: () => mockTerm2,
    });
    const staleStart = manager2.ensureStarted('n-r', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
    }));
    await Promise.resolve();
    mockTerm2.emitInput('stale-dsr');

    const freshRestart = manager2.restartWithRequest(
      'n-r',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
      }),
    );
    await Promise.resolve();
    mockTerm2.emitInput('fresh-dsr');

    pending[1]?.resolve({
      id: 'pty-stale-dsr',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 302,
      cols: 80,
      rows: 24,
    });
    pending[2]?.resolve({
      id: 'pty-fresh-dsr',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 303,
      cols: 80,
      rows: 24,
    });
    await Promise.all([staleStart, freshRestart]);

    expect(ptyApi2.write).toHaveBeenCalledTimes(1);
    expect(ptyApi2.write).toHaveBeenCalledWith('pty-fresh-dsr', 'fresh-dsr');

    // Case 3: destroySession discards queued input before spawn resolves.
    const mockTerm3 = createMockTerminal();
    const ptyApi3: TerminalPtyApi = {
      spawn: vi.fn(
        (): Promise<SpawnResponse> =>
          new Promise<SpawnResponse>((resolve) => {
            pending.push({ resolve, onFrame: () => undefined });
          }),
      ),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const manager3 = new TerminalSessionManager({
      ptyApi: ptyApi3,
      createTerminal: () => mockTerm3,
    });
    const destroyedStart = manager3.ensureStarted(
      'n-del',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
      }),
    );
    await Promise.resolve();
    mockTerm3.emitInput('dropped-dsr');
    manager3.destroySession('n-del');
    pending[3]?.resolve({
      id: 'pty-del',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 304,
      cols: 80,
      rows: 24,
    });
    await destroyedStart;
    expect(ptyApi3.write).not.toHaveBeenCalled();
    expect(ptyApi3.kill).toHaveBeenCalledWith('pty-del');
  });

  it('restaura scrollback antes do spawn uma unica vez e ignora se destruido/resetado durante await', async () => {
    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn(async () => ({
        id: 'pty-scroll',
        floorId: 'floor-ground',
        backend: 'local',
        pid: 400,
        cols: 80,
        rows: 24,
      })),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const mockTerm = createMockTerminal();
    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => mockTerm,
    });

    const loadScrollback = vi.fn(async () => 'linha anterior\r\n');
    await manager.ensureStarted(
      'n-scroll',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
      }),
      { loadScrollback },
    );

    expect(loadScrollback).toHaveBeenCalledTimes(1);
    expect(mockTerm.terminal.write).toHaveBeenCalledWith('linha anterior\r\n');
    expect(ptyApi.spawn).toHaveBeenCalledTimes(1);

    // Calling ensureStarted again after exit must NOT duplicate scrollback.
    const session = manager.get('n-scroll')!;
    session.status = 'exited';
    await manager.ensureStarted(
      'n-scroll',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
      }),
      { loadScrollback },
    );
    expect(loadScrollback).toHaveBeenCalledTimes(1);
    expect(mockTerm.terminal.write).toHaveBeenCalledTimes(1);

    // Race check: destroying while loadScrollback is pending must not write or spawn.
    const pendingLoad: { resolve: ((val: string | null) => void) | null } = {
      resolve: null,
    };
    const mockTerm2 = createMockTerminal();
    const ptyApi2: TerminalPtyApi = {
      spawn: vi.fn(async () => ({
        id: 'pty-never',
        floorId: 'floor-ground',
        backend: 'local',
        pid: 401,
        cols: 80,
        rows: 24,
      })),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const manager2 = new TerminalSessionManager({
      ptyApi: ptyApi2,
      createTerminal: () => mockTerm2,
    });

    const startRace = manager2.ensureStarted(
      'n-race-scroll',
      'floor-ground',
      async () => ({ floorId: 'floor-ground', cwd: 'D:\\Repo' }),
      {
        loadScrollback: () =>
          new Promise<string | null>((resolve) => {
            pendingLoad.resolve = resolve;
          }),
      },
    );
    manager2.destroySession('n-race-scroll');
    pendingLoad.resolve?.('obsoleto');
    await startRace;

    expect(mockTerm2.terminal.write).not.toHaveBeenCalled();
    expect(ptyApi2.spawn).not.toHaveBeenCalled();
  });

  it('resetSession mata PTY, limpa buffer do xterm, limpa disco/metadata e relanca limpo', async () => {
    const ptyApi: TerminalPtyApi = {
      spawn: vi.fn(async () => ({
        id: `pty-${vi.mocked(ptyApi.spawn).mock.calls.length}`,
        floorId: 'floor-ground',
        backend: 'local',
        pid: 500,
        cols: 80,
        rows: 24,
      })),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const mockTerm = createMockTerminal();
    const manager = new TerminalSessionManager({
      ptyApi,
      createTerminal: () => mockTerm,
    });

    await manager.ensureStarted('n-reset', 'floor-ground', async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
      args: ['--resume', 'old-id'],
    }));

    const callOrder: string[] = [];
    const clearScrollback = vi.fn(async () => {
      callOrder.push('clearScrollback');
    });
    const onClearResumeSessionId = vi.fn(() => {
      callOrder.push('clearResumeId');
    });
    const buildFresh = vi.fn(async () => {
      callOrder.push('buildFresh');
      return {
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
        args: [],
      };
    });

    await manager.resetSession('n-reset', 'floor-ground', {
      clearScrollback,
      onClearResumeSessionId,
      buildRequest: buildFresh,
    });

    expect(ptyApi.kill).toHaveBeenCalledWith('pty-1');
    expect(mockTerm.terminal.reset).toHaveBeenCalledTimes(1);
    expect(clearScrollback).toHaveBeenCalledTimes(1);
    expect(onClearResumeSessionId).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual([
      'clearScrollback',
      'clearResumeId',
      'buildFresh',
    ]);
    expect(manager.get('n-reset')?.sessionId).toBe('pty-2');
    expect(manager.get('n-reset')?.scrollbackRestored).toBe(true);
  });

  it('faz fallback automatico de resume uma unica vez em falha de spawn e em saida rapida != 0 sem loop', async () => {
    // Case 1: spawn failure triggers one-shot fallback, second failure stops cleanly (no loop).
    const onClear1 = vi.fn();
    const buildFresh1 = vi.fn(async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
      args: [],
    }));
    const ptyApi1: TerminalPtyApi = {
      spawn: vi.fn(async () => {
        throw new Error('sessão ausente');
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const mockTerm1 = createMockTerminal();
    const manager1 = new TerminalSessionManager({
      ptyApi: ptyApi1,
      createTerminal: () => mockTerm1,
    });

    await manager1.ensureStarted(
      'n-fb-spawn',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
        args: ['--resume', 'stale-id'],
      }),
      {
        resume: {
          hasResumeSessionId: true,
          onClearResumeSessionId: onClear1,
          buildFreshRequest: buildFresh1,
        },
      },
    );

    expect(ptyApi1.spawn).toHaveBeenCalledTimes(2);
    expect(onClear1).toHaveBeenCalledTimes(1);
    expect(buildFresh1).toHaveBeenCalledTimes(1);
    expect(mockTerm1.terminal.write).toHaveBeenCalledWith(RESUME_FALLBACK_NOTICE);
    expect(manager1.get('n-fb-spawn')?.status).toBe('error');

    // Case 2: fast non-zero exit (< 6000ms) triggers one-shot fallback; second fast exit stops cleanly.
    let nowMs = 1000;
    const handlers: Array<(frame: PtyFrame) => void> = [];
    const onClear2 = vi.fn();
    const buildFresh2 = vi.fn(async () => ({
      floorId: 'floor-ground',
      cwd: 'D:\\Repo',
      args: [],
    }));
    const ptyApi2: TerminalPtyApi = {
      spawn: vi.fn(async (_req, onFrame) => {
        handlers.push(onFrame);
        return {
          id: `pty-fast-${handlers.length}`,
          floorId: 'floor-ground',
          backend: 'local',
          pid: 600 + handlers.length,
          cols: 80,
          rows: 24,
        };
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const mockTerm2 = createMockTerminal();
    const manager2 = new TerminalSessionManager({
      ptyApi: ptyApi2,
      createTerminal: () => mockTerm2,
      now: () => nowMs,
      resumeFastExitMs: RESUME_FAST_EXIT_MS,
    });

    await manager2.ensureStarted(
      'n-fb-exit',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
        args: ['--resume', 'missing-id'],
      }),
      {
        resume: {
          hasResumeSessionId: true,
          onClearResumeSessionId: onClear2,
          buildFreshRequest: buildFresh2,
        },
      },
    );

    nowMs += 500;
    handlers[0]?.({ type: 'exit', event: { exitCode: 1, signal: null } });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(onClear2).toHaveBeenCalledTimes(1);
    expect(buildFresh2).toHaveBeenCalledTimes(1);
    expect(ptyApi2.spawn).toHaveBeenCalledTimes(2);
    expect(mockTerm2.terminal.write).toHaveBeenCalledWith(RESUME_FALLBACK_NOTICE);

    // Second fast exit must NOT retry again.
    nowMs += 500;
    handlers[1]?.({ type: 'exit', event: { exitCode: 1, signal: null } });
    await Promise.resolve();
    expect(ptyApi2.spawn).toHaveBeenCalledTimes(2);
    expect(manager2.get('n-fb-exit')?.status).toBe('exited');

    // Case 3: slow non-zero exit (>= 6000ms) must NOT trigger fallback.
    let slowNow = 10000;
    const slowCapture: { handler: ((frame: PtyFrame) => void) | null } = {
      handler: null,
    };
    const onClear3 = vi.fn();
    const ptyApi3: TerminalPtyApi = {
      spawn: vi.fn(async (_req, onFrame) => {
        slowCapture.handler = onFrame;
        return {
          id: 'pty-slow',
          floorId: 'floor-ground',
          backend: 'local',
          pid: 700,
          cols: 80,
          rows: 24,
        };
      }),
      write: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
    };
    const manager3 = new TerminalSessionManager({
      ptyApi: ptyApi3,
      createTerminal: () => createMockTerminal(),
      now: () => slowNow,
      resumeFastExitMs: RESUME_FAST_EXIT_MS,
    });
    await manager3.ensureStarted(
      'n-slow',
      'floor-ground',
      async () => ({
        floorId: 'floor-ground',
        cwd: 'D:\\Repo',
        args: ['--resume', 'ok-id'],
      }),
      {
        resume: {
          hasResumeSessionId: true,
          onClearResumeSessionId: onClear3,
          buildFreshRequest: async () => ({
            floorId: 'floor-ground',
            cwd: 'D:\\Repo',
          }),
        },
      },
    );
    slowNow += RESUME_FAST_EXIT_MS + 1;
    slowCapture.handler?.({ type: 'exit', event: { exitCode: 1, signal: null } });
    await Promise.resolve();
    expect(onClear3).not.toHaveBeenCalled();
    expect(ptyApi3.spawn).toHaveBeenCalledTimes(1);
    expect(manager3.get('n-slow')?.status).toBe('exited');
  });
});
