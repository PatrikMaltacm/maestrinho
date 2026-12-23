import { Channel, invoke } from '@tauri-apps/api/core';

export const PTY_FRAME_DATA = 0x01 as const;
export const PTY_FRAME_EXIT = 0x02 as const;

export type PtyErrorCode =
  | 'invalidSessionId'
  | 'alreadyExists'
  | 'notFound'
  | 'invalidCwd'
  | 'invalidSize'
  | 'invalidCommand'
  | 'spawnFailed'
  | 'io';

export interface PtyError {
  code: PtyErrorCode;
  message: string;
}

export interface PtySpawnRequest {
  id?: string | null;
  nodeId?: string | null;
  roleId?: string | null;
  projectRoot?: string | null;
  floorId: string;
  command?: string | null;
  args?: string[];
  cwd: string;
  env?: Record<string, string>;
  cols?: number | null;
  rows?: number | null;
}

export interface PtySpawnResponse {
  id: string;
  floorId: string;
  backend: string;
  pid: number | null;
  cols: number;
  rows: number;
}

export interface PtyExitEvent {
  exitCode: number | null;
  signal: string | null;
}

export type PtyFrame =
  | { type: 'data'; bytes: Uint8Array }
  | { type: 'exit'; event: PtyExitEvent };

export type PtyRawPayload = ArrayBuffer | ArrayBufferView | number[];

const PTY_ERROR_CODES: ReadonlySet<string> = new Set<PtyErrorCode>([
  'invalidSessionId',
  'alreadyExists',
  'notFound',
  'invalidCwd',
  'invalidSize',
  'invalidCommand',
  'spawnFailed',
  'io',
]);

const textDecoder = new TextDecoder('utf-8');

export function isPtyError(value: unknown): value is PtyError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    PTY_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

function toUint8Array(payload: unknown): Uint8Array | null {
  if (payload instanceof ArrayBuffer) {
    return new Uint8Array(payload);
  }
  if (ArrayBuffer.isView(payload)) {
    return new Uint8Array(
      payload.buffer,
      payload.byteOffset,
      payload.byteLength,
    );
  }
  if (Array.isArray(payload)) {
    return Uint8Array.from(payload);
  }
  return null;
}

/**
 * Decodes a tagged raw frame delivered by the dedicated Tauri PTY Channel.
 * Data frames return a zero-copy Uint8Array view for binary payloads (or a byte array copy
 * when Tauri falls back to JSON postMessage delivery), preserving exact UTF-8/ANSI bytes.
 */
export function decodePtyFrame(payload: PtyRawPayload): PtyFrame | null {
  const view = toUint8Array(payload);
  if (!view) {
    return null;
  }
  const tag = view[0];
  if (tag === undefined) {
    return null;
  }

  if (tag === PTY_FRAME_DATA) {
    return {
      type: 'data',
      bytes: view.subarray(1),
    };
  }

  if (tag === PTY_FRAME_EXIT) {
    try {
      const parsed = JSON.parse(textDecoder.decode(view.subarray(1))) as Partial<PtyExitEvent>;
      return {
        type: 'exit',
        event: {
          exitCode: typeof parsed.exitCode === 'number' ? parsed.exitCode : null,
          signal: typeof parsed.signal === 'string' ? parsed.signal : null,
        },
      };
    } catch {
      return {
        type: 'exit',
        event: { exitCode: null, signal: null },
      };
    }
  }

  return null;
}

export async function ptySpawn(
  request: PtySpawnRequest,
  onFrame: (frame: PtyFrame) => void,
): Promise<PtySpawnResponse> {
  const onOutput = new Channel<PtyRawPayload>();
  onOutput.onmessage = (payload) => {
    const frame = decodePtyFrame(payload);
    if (frame) {
      onFrame(frame);
    }
  };

  return invoke<PtySpawnResponse>('pty_spawn', {
    request,
    onOutput,
  });
}

export async function ptyWrite(id: string, data: string): Promise<void> {
  return invoke<void>('pty_write', { id, data });
}

export async function ptyResize(
  id: string,
  cols: number,
  rows: number,
): Promise<void> {
  return invoke<void>('pty_resize', { id, cols, rows });
}

export async function ptyKill(id: string): Promise<void> {
  return invoke<void>('pty_kill', { id });
}
