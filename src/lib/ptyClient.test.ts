import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  PTY_FRAME_DATA,
  PTY_FRAME_EXIT,
  decodePtyFrame,
  isPtyError,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  type PtyFrame,
  type PtyRawPayload,
  type PtySpawnResponse,
} from './ptyClient';

const mockChannelInstances: Array<{
  onmessage: ((payload: PtyRawPayload) => void) | null;
}> = [];

vi.mock('@tauri-apps/api/core', () => {
  class MockChannel<T> {
    onmessage: ((payload: T) => void) | null = null;
    constructor() {
      mockChannelInstances.push(
        this as unknown as {
          onmessage: ((payload: PtyRawPayload) => void) | null;
        },
      );
    }
  }

  return {
    Channel: MockChannel,
    invoke: vi.fn(),
  };
});

const mockedInvoke = vi.mocked(invoke);

function toArrayBuffer(bytes: number[]): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

describe('ptyClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChannelInstances.length = 0;
  });

  it('decodifica frames binarios raw de dados e exit sem corromper bytes UTF-8', () => {
    const rawUtf8 = new TextEncoder().encode('café');
    const dataBuf = toArrayBuffer([PTY_FRAME_DATA, ...rawUtf8]);
    const decodedData = decodePtyFrame(dataBuf);
    expect(decodedData?.type).toBe('data');
    if (decodedData?.type === 'data') {
      expect(new TextDecoder().decode(decodedData.bytes)).toBe('café');
    }

    const exitJson = new TextEncoder().encode(
      JSON.stringify({ exitCode: 0, signal: null }),
    );
    const exitBuf = toArrayBuffer([PTY_FRAME_EXIT, ...exitJson]);
    expect(decodePtyFrame(exitBuf)).toEqual({
      type: 'exit',
      event: { exitCode: 0, signal: null },
    });

    expect(decodePtyFrame(new ArrayBuffer(0))).toBeNull();
    expect(decodePtyFrame(toArrayBuffer([0xff, 0x01]))).toBeNull();
    expect(decodePtyFrame([])).toBeNull();
    expect(decodePtyFrame(null as unknown as PtyRawPayload)).toBeNull();
  });

  it('decodifica payloads Uint8Array (com byteOffset) e number[] de fallback do Tauri', () => {
    const sample = '\x1b[38;2;219;177;49m▀ café\x1b[m';
    const rawUtf8 = new TextEncoder().encode(sample);
    const frameBytes = [PTY_FRAME_DATA, ...rawUtf8];

    // Uint8Array view with non-zero byteOffset (zero-copy slice)
    const padded = new Uint8Array([0xaa, 0xbb, ...frameBytes, 0xcc]);
    const offsetView = padded.subarray(2, 2 + frameBytes.length);
    const fromView = decodePtyFrame(offsetView);
    expect(fromView?.type).toBe('data');
    if (fromView?.type === 'data') {
      expect(new TextDecoder().decode(fromView.bytes)).toBe(sample);
    }

    // Fallback JSON number[] payload (Tauri postMessage path for >= 1024-byte frames)
    const fromArray = decodePtyFrame(frameBytes);
    expect(fromArray?.type).toBe('data');
    if (fromArray?.type === 'data') {
      expect(new TextDecoder().decode(fromArray.bytes)).toBe(sample);
    }

    const exitJson = new TextEncoder().encode(
      JSON.stringify({ exitCode: 7, signal: 'SIGTERM' }),
    );
    const exitArray = [PTY_FRAME_EXIT, ...exitJson];
    expect(decodePtyFrame(exitArray)).toEqual({
      type: 'exit',
      event: { exitCode: 7, signal: 'SIGTERM' },
    });
  });

  it('reconhece apenas erros estruturados PtyError', () => {
    expect(isPtyError({ code: 'invalidSize', message: '0x0' })).toBe(true);
    expect(isPtyError({ code: 'other', message: 'nope' })).toBe(false);
    expect(isPtyError(null)).toBe(false);
  });

  it('conecta Channel dedicado em ptySpawn e encaminha write/resize/kill', async () => {
    const spawnResponse: PtySpawnResponse = {
      id: 'pty-1',
      floorId: 'floor-ground',
      backend: 'local',
      pid: 1234,
      cols: 80,
      rows: 24,
    };
    mockedInvoke.mockResolvedValueOnce(spawnResponse);

    const received: PtyFrame[] = [];
    const result = await ptySpawn(
      { floorId: 'floor-ground', cwd: 'D:\\Projetos\\Teste' },
      (frame) => received.push(frame),
    );
    expect(result).toEqual(spawnResponse);
    expect(mockChannelInstances).toHaveLength(1);

    mockChannelInstances[0]?.onmessage?.(
      toArrayBuffer([PTY_FRAME_DATA, 0x6f, 0x6b]),
    );
    mockChannelInstances[0]?.onmessage?.([PTY_FRAME_DATA, 0x68, 0x69]);
    const padded = new Uint8Array([0xff, PTY_FRAME_DATA, 0x21, 0xee]);
    mockChannelInstances[0]?.onmessage?.(padded.subarray(1, 3));
    expect(received).toHaveLength(3);
    expect(received.map((f) => f.type)).toEqual(['data', 'data', 'data']);
    expect(
      received
        .map((f) =>
          f.type === 'data' ? new TextDecoder().decode(f.bytes) : '',
        )
        .join(''),
    ).toBe('okhi!');

    mockedInvoke.mockResolvedValueOnce(undefined);
    await ptyWrite('pty-1', 'echo ok\r');
    expect(mockedInvoke).toHaveBeenLastCalledWith('pty_write', {
      id: 'pty-1',
      data: 'echo ok\r',
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await ptyResize('pty-1', 120, 40);
    expect(mockedInvoke).toHaveBeenLastCalledWith('pty_resize', {
      id: 'pty-1',
      cols: 120,
      rows: 40,
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await ptyKill('pty-1');
    expect(mockedInvoke).toHaveBeenLastCalledWith('pty_kill', { id: 'pty-1' });
  });
});
