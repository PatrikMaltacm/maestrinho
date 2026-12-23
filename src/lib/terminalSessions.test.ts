import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RESIZE_DEBOUNCE_MS,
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
});
