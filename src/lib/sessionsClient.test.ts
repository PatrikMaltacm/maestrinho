import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  cleanupOrphanSessions,
  clearSessionScrollback,
  isSessionError,
  listAgyConversations,
  readSessionScrollback,
} from './sessionsClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

describe('sessionsClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('valida estrutura de SessionError tipado', () => {
    expect(isSessionError({ code: 'invalidPath', message: 'fora do root' })).toBe(true);
    expect(isSessionError({ code: 'invalidNodeId', message: 'id inválido' })).toBe(true);
    expect(isSessionError({ code: 'io', message: 'falha' })).toBe(true);
    expect(isSessionError({ code: 'other', message: 'nao' })).toBe(false);
    expect(isSessionError(null)).toBe(false);
  });

  it('invoca comandos Tauri esperados para scrollback, órfãos e conversas agy', async () => {
    mockedInvoke.mockResolvedValueOnce('histórico salvo');
    await expect(
      readSessionScrollback('D:\\Repo\\Café', 'node-1'),
    ).resolves.toBe('histórico salvo');
    expect(mockedInvoke).toHaveBeenCalledWith('session_read_scrollback', {
      projectRoot: 'D:\\Repo\\Café',
      nodeId: 'node-1',
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await clearSessionScrollback('D:\\Repo\\Café', 'node-1');
    expect(mockedInvoke).toHaveBeenCalledWith('session_clear_scrollback', {
      projectRoot: 'D:\\Repo\\Café',
      nodeId: 'node-1',
    });

    mockedInvoke.mockResolvedValueOnce(2);
    await expect(
      cleanupOrphanSessions('D:\\Repo\\Café', ['node-1', 'node-2']),
    ).resolves.toBe(2);
    expect(mockedInvoke).toHaveBeenCalledWith('session_cleanup_orphans', {
      projectRoot: 'D:\\Repo\\Café',
      activeNodeIds: ['node-1', 'node-2'],
    });

    mockedInvoke.mockResolvedValueOnce(['uuid-1', 'uuid-2']);
    await expect(listAgyConversations()).resolves.toEqual(['uuid-1', 'uuid-2']);
    expect(mockedInvoke).toHaveBeenCalledWith('provider_list_agy_conversations');
  });
});
