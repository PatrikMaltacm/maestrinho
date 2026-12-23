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

export const RESIZE_DEBOUNCE_MS = 100;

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
  webglDisabled: boolean;
  resizeTimer: ReturnType<typeof setTimeout> | null;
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
  const terminal = new Terminal({
    cursorBlink: true,
    fontSize: 13,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    theme: {
      background: '#09090b',
      foreground: '#f4f4f5',
      cursor: '#34d399',
      selectionBackground: '#3f3f46',
    },
    scrollback: 5000,
    convertEol: false,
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

  constructor(options?: {
    ptyApi?: TerminalPtyApi;
    createTerminal?: () => { terminal: TerminalLike; fitAddon: FitAddonLike };
    resizeDebounceMs?: number;
  }) {
    this.ptyApi = options?.ptyApi ?? defaultPtyApi;
    this.createTerminal = options?.createTerminal ?? createDefaultTerminalPair;
    this.resizeDebounceMs = options?.resizeDebounceMs ?? RESIZE_DEBOUNCE_MS;
  }

  getOrCreate(nodeId: string, floorId: string): TerminalSession {
    const existing = this.sessions.get(nodeId);
    if (existing) {
      return existing;
    }

    const host = document.createElement('div');
    host.className = 'h-full w-full overflow-hidden';
    const { terminal, fitAddon } = this.createTerminal();
    terminal.open(host);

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
      webglDisabled: false,
      resizeTimer: null,
      dataDisposable: null,
      listeners: new Set(),
    };

    session.dataDisposable = terminal.onData((data) => {
      if (session.sessionId && session.status === 'running') {
        void this.ptyApi.write(session.sessionId, data).catch(() => {
          // Session may have just exited; exit frame handles status update.
        });
      }
    });

    this.sessions.set(nodeId, session);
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
  ): Promise<void> {
    const session = this.getOrCreate(nodeId, floorId);
    if (session.status === 'starting' || session.status === 'running') {
      return;
    }
    await this.spawnIntoSession(session, buildRequest);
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
    session.lastCols = 0;
    session.lastRows = 0;
    await this.spawnIntoSession(session, buildRequest);
  }

  private async spawnIntoSession(
    session: TerminalSession,
    buildRequest: () => Promise<PtySpawnRequest>,
  ): Promise<void> {
    const epoch = ++session.spawnEpoch;
    session.status = 'starting';
    session.error = null;
    session.exitCode = null;
    emit(session);

    try {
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
          session.status = 'exited';
          session.exitCode = frame.event.exitCode;
          session.sessionId = null;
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
      emit(session);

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

  scheduleResize(nodeId: string, cols: number, rows: number): void {
    const session = this.sessions.get(nodeId);
    if (!session || cols <= 0 || rows <= 0) {
      return;
    }
    const safeCols = Math.floor(cols);
    const safeRows = Math.floor(rows);
    if (safeCols === session.lastCols && safeRows === session.lastRows) {
      return;
    }

    this.clearResizeTimer(session);
    session.resizeTimer = setTimeout(() => {
      session.resizeTimer = null;
      const current = this.sessions.get(nodeId);
      if (
        !current ||
        !current.sessionId ||
        current.status !== 'running' ||
        (safeCols === current.lastCols && safeRows === current.lastRows)
      ) {
        return;
      }
      current.lastCols = safeCols;
      current.lastRows = safeRows;
      void this.ptyApi.resize(current.sessionId, safeCols, safeRows).catch(() => {
        // Ignore transient resize errors if the process just terminated.
      });
    }, this.resizeDebounceMs);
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
