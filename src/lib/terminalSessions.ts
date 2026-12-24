import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import {
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  type PtyFrame,
  type PtySpawnRequest,
  type PtySpawnResponse,
} from './ptyClient';
import {
  TERMINAL_FONT_FAMILY,
  TERMINAL_FONT_SIZE,
  TERMINAL_LINE_HEIGHT,
} from './terminalSizing';

export const RESIZE_DEBOUNCE_MS = 140;
export const RESUME_FAST_EXIT_MS = 6000;
export const RESUME_FALLBACK_NOTICE =
  '\r\n\x1b[33m[sessão anterior indisponível; iniciando nova conversa]\x1b[0m\r\n';
const MAX_PENDING_INPUT_CHUNKS = 64;

export type TerminalLifecycleState = 'idle' | 'starting' | 'running' | 'exited' | 'error';

export interface TerminalSnapshot {
  status: TerminalLifecycleState;
  exitCode: number | null;
  error: string | null;
  sessionId: string | null;
}

export interface TerminalLike {
  cols: number;
  rows: number;
  open: (parent: HTMLElement) => void;
  write: (data: string | Uint8Array) => void;
  resize: (cols: number, rows: number) => void;
  refresh: (start: number, end: number) => void;
  reset?: () => void;
  clear?: () => void;
  focus: () => void;
  onData: (listener: (data: string) => void) => { dispose: () => void };
  dispose: () => void;
  loadAddon: (addon: FitAddon) => void;
}

export interface FitAddonLike {
  fit: () => void;
  dispose: () => void;
}

export interface TerminalPtyApi {
  spawn: (
    request: PtySpawnRequest,
    onFrame: (frame: PtyFrame) => void,
  ) => Promise<PtySpawnResponse>;
  write: (id: string, data: string) => Promise<void>;
  resize: (id: string, cols: number, rows: number) => Promise<void>;
  kill: (id: string) => Promise<void>;
}

export interface ResumeOptions {
  /** Whether the initial launch request attempts to resume a prior provider session. */
  hasResumeSessionId: boolean;
  /** Clears persisted `metadata.providerSessionId` when fallback triggers. */
  onClearResumeSessionId: () => void;
  /** Builds a clean launch request without `resumeSessionId`. */
  buildFreshRequest: () => Promise<PtySpawnRequest>;
}

export interface StartSessionOptions {
  /** Reads saved scrollback before spawning (restored at most once per session). */
  loadScrollback?: () => Promise<string | null>;
  /** Automatic one-shot fallback when resuming a stale/missing provider session. */
  resume?: ResumeOptions;
}

export interface ResetSessionOptions {
  clearScrollback?: () => Promise<void>;
  onClearResumeSessionId?: () => void;
  buildRequest: () => Promise<PtySpawnRequest>;
}

export interface TerminalSession {
  nodeId: string;
  floorId: string;
  host: HTMLDivElement;
  terminal: TerminalLike;
  fitAddon: FitAddonLike;
  sessionId: string | null;
  status: TerminalLifecycleState;
  exitCode: number | null;
  error: string | null;
  lastCols: number;
  lastRows: number;
  spawnEpoch: number;
  scrollbackRestored: boolean;
  resumeFallbackUsed: boolean;
  spawnedAtMs: number | null;
  opened: boolean;
  webglDisabled: boolean;
  resizeTimer: ReturnType<typeof setTimeout> | null;
  pendingInput: string[];
  dataDisposable: { dispose: () => void } | null;
  listeners: Set<(snapshot: TerminalSnapshot) => void>;
}

const defaultPtyApi: TerminalPtyApi = {
  spawn: ptySpawn,
  write: ptyWrite,
  resize: ptyResize,
  kill: ptyKill,
};

function createDefaultTerminalPair(): {
  terminal: TerminalLike;
  fitAddon: FitAddonLike;
} {
  const isWindows =
    typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const terminal = new Terminal({
    cursorBlink: true,
    fontSize: TERMINAL_FONT_SIZE,
    lineHeight: TERMINAL_LINE_HEIGHT,
    fontFamily: TERMINAL_FONT_FAMILY,
    theme: {
      background: '#09090b',
      foreground: '#f4f4f5',
      cursor: '#34d399',
      selectionBackground: '#3f3f46',
    },
    scrollback: 5000,
    convertEol: false,
    ...(isWindows
      ? { windowsPty: { backend: 'conpty' as const, buildNumber: 22621 } }
      : {}),
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  return { terminal, fitAddon };
}

function formatError(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg;
    }
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  return 'Falha ao comunicar com o PTY.';
}

function getSnapshot(session: TerminalSession): TerminalSnapshot {
  return {
    status: session.status,
    exitCode: session.exitCode,
    error: session.error,
    sessionId: session.sessionId,
  };
}

function emit(session: TerminalSession): void {
  const snap = getSnapshot(session);
  for (const listener of session.listeners) {
    listener(snap);
  }
}

/**
 * Keeps live xterm.js instances and PTY sessions alive across viewport culling,
 * Lift overlays, and Dock transitions. Sessions are killed only when the node/Floor
 * is removed or when switching projects.
 */
export class TerminalSessionManager {
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly ptyApi: TerminalPtyApi;
  private readonly createTerminal: () => {
    terminal: TerminalLike;
    fitAddon: FitAddonLike;
  };
  private readonly resizeDebounceMs: number;
  private readonly resumeFastExitMs: number;
  private readonly now: () => number;

  constructor(options?: {
    ptyApi?: TerminalPtyApi;
    createTerminal?: () => { terminal: TerminalLike; fitAddon: FitAddonLike };
    resizeDebounceMs?: number;
    resumeFastExitMs?: number;
    now?: () => number;
  }) {
    this.ptyApi = options?.ptyApi ?? defaultPtyApi;
    this.createTerminal = options?.createTerminal ?? createDefaultTerminalPair;
    this.resizeDebounceMs = options?.resizeDebounceMs ?? RESIZE_DEBOUNCE_MS;
    this.resumeFastExitMs = options?.resumeFastExitMs ?? RESUME_FAST_EXIT_MS;
    this.now = options?.now ?? (() => Date.now());
  }

  getOrCreate(nodeId: string, floorId: string): TerminalSession {
    const existing = this.sessions.get(nodeId);
    if (existing) {
      return existing;
    }

    const host = document.createElement('div');
    host.className = 'h-full w-full overflow-hidden';
    const { terminal, fitAddon } = this.createTerminal();

    const session: TerminalSession = {
      nodeId,
      floorId,
      host,
      terminal,
      fitAddon,
      sessionId: null,
      status: 'idle',
      exitCode: null,
      error: null,
      lastCols: 0,
      lastRows: 0,
      spawnEpoch: 0,
      scrollbackRestored: false,
      resumeFallbackUsed: false,
      spawnedAtMs: null,
      opened: false,
      webglDisabled: false,
      resizeTimer: null,
      pendingInput: [],
      dataDisposable: null,
      listeners: new Set(),
    };

    session.dataDisposable = terminal.onData((data) => {
      if (session.sessionId && session.status === 'running') {
        void this.ptyApi.write(session.sessionId, data).catch(() => {
          // Session may have just exited; exit frame handles status update.
        });
      } else if (
        session.status === 'starting' &&
        session.pendingInput.length < MAX_PENDING_INPUT_CHUNKS
      ) {
        // Buffer early terminal responses (e.g. ConPTY DSR \x1b[1;1R) emitted before spawn resolves.
        session.pendingInput.push(data);
      }
    });

    this.sessions.set(nodeId, session);
    return session;
  }

  /**
   * Attaches the persistent terminal host to a live DOM container and lazily calls
   * `terminal.open()` only once connected so xterm.js measures valid metrics.
   */
  attach(
    nodeId: string,
    floorId: string,
    container: HTMLElement,
  ): TerminalSession {
    const session = this.getOrCreate(nodeId, floorId);
    if (session.host.parentElement !== container) {
      container.appendChild(session.host);
    }
    if (!session.opened && session.host.isConnected) {
      session.terminal.open(session.host);
      session.opened = true;
    }
    return session;
  }

  get(nodeId: string): TerminalSession | undefined {
    return this.sessions.get(nodeId);
  }

  subscribe(
    nodeId: string,
    listener: (snapshot: TerminalSnapshot) => void,
  ): () => void {
    const session = this.sessions.get(nodeId);
    if (!session) {
      return () => undefined;
    }
    session.listeners.add(listener);
    listener(getSnapshot(session));
    return () => {
      session.listeners.delete(listener);
    };
  }

  async ensureStarted(
    nodeId: string,
    floorId: string,
    buildRequest: () => Promise<PtySpawnRequest>,
    options?: StartSessionOptions,
  ): Promise<void> {
    const session = this.getOrCreate(nodeId, floorId);
    if (session.status === 'starting' || session.status === 'running') {
      return;
    }
    await this.spawnIntoSession(session, buildRequest, options, true);
  }

  private isCurrent(session: TerminalSession, epoch: number): boolean {
    return (
      this.sessions.get(session.nodeId) === session &&
      session.spawnEpoch === epoch
    );
  }

  async restartWithRequest(
    nodeId: string,
    floorId: string,
    buildRequest: () => Promise<PtySpawnRequest>,
    options?: Omit<StartSessionOptions, 'loadScrollback'>,
  ): Promise<void> {
    const session = this.getOrCreate(nodeId, floorId);
    const epoch = ++session.spawnEpoch;
    if (session.sessionId) {
      const oldId = session.sessionId;
      session.sessionId = null;
      await this.ptyApi.kill(oldId).catch(() => undefined);
    }
    if (!this.isCurrent(session, epoch)) {
      return;
    }
    this.clearResizeTimer(session);
    session.pendingInput = [];
    session.lastCols = 0;
    session.lastRows = 0;
    session.resumeFallbackUsed = false;
    await this.spawnIntoSession(session, buildRequest, options, true);
  }

  /**
   * Starts a brand-new conversation: kills the active PTY, clears the xterm buffer,
   * clears persisted scrollback, clears `metadata.providerSessionId`, and relaunches cleanly.
   */
  async resetSession(
    nodeId: string,
    floorId: string,
    options: ResetSessionOptions,
  ): Promise<void> {
    const session = this.getOrCreate(nodeId, floorId);
    const epoch = ++session.spawnEpoch;
    session.scrollbackRestored = true;
    session.resumeFallbackUsed = false;
    session.spawnedAtMs = null;

    if (session.sessionId) {
      const oldId = session.sessionId;
      session.sessionId = null;
      await this.ptyApi.kill(oldId).catch(() => undefined);
    }
    if (!this.isCurrent(session, epoch)) {
      return;
    }

    this.clearResizeTimer(session);
    session.pendingInput = [];
    session.lastCols = 0;
    session.lastRows = 0;

    try {
      if (typeof session.terminal.reset === 'function') {
        session.terminal.reset();
      } else if (typeof session.terminal.clear === 'function') {
        session.terminal.clear();
      }
    } catch {
      // Ignore terminal reset errors while disposing.
    }

    await options.clearScrollback?.().catch(() => undefined);
    if (!this.isCurrent(session, epoch)) {
      return;
    }

    options.onClearResumeSessionId?.();
    await this.spawnIntoSession(session, options.buildRequest, undefined, false);
  }

  private async spawnIntoSession(
    session: TerminalSession,
    buildRequest: () => Promise<PtySpawnRequest>,
    options?: StartSessionOptions,
    allowResumeFallback = false,
  ): Promise<void> {
    const epoch = ++session.spawnEpoch;
    const resume = options?.resume;
    session.pendingInput = [];
    session.status = 'starting';
    session.error = null;
    session.exitCode = null;
    session.spawnedAtMs = null;
    emit(session);

    try {
      if (options?.loadScrollback && !session.scrollbackRestored) {
        const saved = await options.loadScrollback().catch(() => null);
        if (!this.isCurrent(session, epoch)) {
          return;
        }
        if (!session.scrollbackRestored) {
          session.scrollbackRestored = true;
          if (saved && saved.length > 0) {
            session.terminal.write(saved);
          }
        }
      }

      const request = await buildRequest();
      if (!this.isCurrent(session, epoch)) {
        return;
      }

      const response = await this.ptyApi.spawn(request, (frame) => {
        if (!this.isCurrent(session, epoch)) {
          return;
        }
        if (frame.type === 'data') {
          session.terminal.write(frame.bytes);
        } else {
          const elapsedMs =
            session.spawnedAtMs !== null
              ? this.now() - session.spawnedAtMs
              : Number.POSITIVE_INFINITY;
          if (
            allowResumeFallback &&
            resume?.hasResumeSessionId &&
            !session.resumeFallbackUsed &&
            frame.event.exitCode !== null &&
            frame.event.exitCode !== 0 &&
            elapsedMs < this.resumeFastExitMs
          ) {
            session.resumeFallbackUsed = true;
            session.sessionId = null;
            this.clearResizeTimer(session);
            session.terminal.write(RESUME_FALLBACK_NOTICE);
            resume.onClearResumeSessionId();
            void this.spawnIntoSession(
              session,
              resume.buildFreshRequest,
              undefined,
              false,
            );
            return;
          }

          session.status = 'exited';
          session.exitCode = frame.event.exitCode;
          session.sessionId = null;
          session.spawnedAtMs = null;
          this.clearResizeTimer(session);
          const codeLabel =
            frame.event.exitCode !== null ? frame.event.exitCode : '?';
          session.terminal.write(
            `\r\n\x1b[90m[processo encerrado (código ${codeLabel})]\x1b[0m\r\n`,
          );
          emit(session);
        }
      });

      if (!this.isCurrent(session, epoch)) {
        // Node was removed or restarted while spawn was in flight: kill stale PTY immediately.
        void this.ptyApi.kill(response.id).catch(() => undefined);
        return;
      }

      session.sessionId = response.id;
      session.status = 'running';
      session.lastCols = response.cols;
      session.lastRows = response.rows;
      session.spawnedAtMs = this.now();
      emit(session);

      if (session.pendingInput.length > 0) {
        const queued = session.pendingInput.splice(0);
        for (const chunk of queued) {
          void this.ptyApi.write(response.id, chunk).catch(() => undefined);
        }
      }

      if (session.terminal.cols > 0 && session.terminal.rows > 0) {
        this.scheduleResize(
          session.nodeId,
          session.terminal.cols,
          session.terminal.rows,
        );
      }
    } catch (err) {
      if (!this.isCurrent(session, epoch)) {
        return;
      }
      if (
        allowResumeFallback &&
        resume?.hasResumeSessionId &&
        !session.resumeFallbackUsed
      ) {
        session.resumeFallbackUsed = true;
        session.pendingInput = [];
        session.terminal.write(RESUME_FALLBACK_NOTICE);
        resume.onClearResumeSessionId();
        await this.spawnIntoSession(
          session,
          resume.buildFreshRequest,
          undefined,
          false,
        );
        return;
      }

      session.pendingInput = [];
      session.status = 'error';
      session.error = formatError(err);
      emit(session);
    }
  }

  async writeToNode(nodeId: string, data: string): Promise<boolean> {
    const session = this.sessions.get(nodeId);
    if (!session || !session.sessionId || session.status !== 'running') {
      return false;
    }
    await this.ptyApi.write(session.sessionId, data);
    return true;
  }

  /**
   * Resizes both xterm.js and the backend PTY in lockstep to prevent ConPTY/TUI drift
   * during continuous drag-resizes.
   */
  applyResize(
    nodeId: string,
    cols: number,
    rows: number,
    options?: { immediate?: boolean },
  ): void {
    const session = this.sessions.get(nodeId);
    if (!session || cols <= 0 || rows <= 0) {
      return;
    }
    const safeCols = Math.floor(cols);
    const safeRows = Math.floor(rows);
    const sameTerminal =
      session.terminal.cols === safeCols && session.terminal.rows === safeRows;
    const samePty =
      safeCols === session.lastCols && safeRows === session.lastRows;
    if (sameTerminal && samePty) {
      return;
    }

    const commit = () => {
      const current = this.sessions.get(nodeId);
      if (!current) {
        return;
      }
      if (current.opened && (current.terminal.cols !== safeCols || current.terminal.rows !== safeRows)) {
        try {
          current.terminal.resize(safeCols, safeRows);
        } catch {
          // Ignore transient resize errors while terminal is disposing.
        }
      }
      if (!current.sessionId || current.status !== 'running') {
        current.lastCols = safeCols;
        current.lastRows = safeRows;
        return;
      }
      if (safeCols === current.lastCols && safeRows === current.lastRows) {
        if (current.opened) {
          try {
            current.terminal.refresh(0, Math.max(0, safeRows - 1));
          } catch {
            // Ignore refresh errors on closed terminal.
          }
        }
        return;
      }
      current.lastCols = safeCols;
      current.lastRows = safeRows;
      void this.ptyApi
        .resize(current.sessionId, safeCols, safeRows)
        .then(() => {
          const latest = this.sessions.get(nodeId);
          if (latest && latest.opened && latest.terminal.rows > 0) {
            try {
              latest.terminal.refresh(0, Math.max(0, latest.terminal.rows - 1));
            } catch {
              // Ignore refresh errors on closed terminal.
            }
          }
        })
        .catch(() => {
          // Ignore transient resize errors if the process just terminated.
        });
    };

    this.clearResizeTimer(session);
    if (options?.immediate) {
      commit();
      return;
    }

    session.resizeTimer = setTimeout(() => {
      session.resizeTimer = null;
      commit();
    }, this.resizeDebounceMs);
  }

  scheduleResize(nodeId: string, cols: number, rows: number): void {
    this.applyResize(nodeId, cols, rows, { immediate: false });
  }

  private clearResizeTimer(session: TerminalSession): void {
    if (session.resizeTimer !== null) {
      clearTimeout(session.resizeTimer);
      session.resizeTimer = null;
    }
  }

  destroySession(nodeId: string): void {
    const session = this.sessions.get(nodeId);
    if (!session) {
      return;
    }
    this.sessions.delete(nodeId);
    session.spawnEpoch += 1;
    session.pendingInput = [];
    this.clearResizeTimer(session);
    session.dataDisposable?.dispose();
    session.listeners.clear();
    if (session.sessionId) {
      const idToKill = session.sessionId;
      session.sessionId = null;
      void this.ptyApi.kill(idToKill).catch(() => undefined);
    }
    session.host.remove();
    session.fitAddon.dispose();
    session.terminal.dispose();
  }

  destroyFloorSessions(floorId: string): void {
    const ids: string[] = [];
    for (const [id, session] of this.sessions.entries()) {
      if (session.floorId === floorId) {
        ids.push(id);
      }
    }
    for (const id of ids) {
      this.destroySession(id);
    }
  }

  destroyAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.destroySession(id);
    }
  }
}

export const terminalSessions = new TerminalSessionManager();
