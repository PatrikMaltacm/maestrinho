import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  FILETREE_CHANGED_EVENT,
  formatFileSize,
  formatFileTreeError,
  getParentDir,
  isFileTreeError,
  listFileTreeDir,
  onFileTreeChanged,
  readFilePreview,
  unwatchFileTree,
  watchFileTree,
  type FilePreview,
  type FileTreeChangedEvent,
  type FileTreeEntry,
} from './fileTreeClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedListen = vi.mocked(listen);

describe('fileTreeClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reconhece erros estruturados FileTreeError e formata tamanhos/caminhos', () => {
    expect(isFileTreeError({ code: 'invalidPath', message: 'ruim' })).toBe(true);
    expect(isFileTreeError({ code: 'notFound', message: 'sumiu' })).toBe(true);
    expect(isFileTreeError({ code: 'watcherFailed', message: 'erro' })).toBe(true);
    expect(isFileTreeError({ code: 'io', message: 'disco' })).toBe(true);
    expect(isFileTreeError({ code: 'other', message: 'x' })).toBe(false);
    expect(formatFileTreeError({ code: 'invalidPath', message: 'bloqueado' })).toBe('bloqueado');
    expect(getParentDir('src/components/App.tsx')).toBe('src/components');
    expect(getParentDir('README.md')).toBe('');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KiB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.0 MiB');
  });

  it('encaminha comandos IPC filetree_* e registra listener filetree:changed', async () => {
    const entries: FileTreeEntry[] = [
      {
        name: 'src',
        relativePath: 'src',
        isDir: true,
        size: 0,
        extension: null,
        hasChildren: true,
      },
    ];
    mockedInvoke.mockResolvedValueOnce(entries);
    await expect(
      listFileTreeDir('D:\\Projetos\\Área Café', 'src', true),
    ).resolves.toEqual(entries);
    expect(mockedInvoke).toHaveBeenLastCalledWith('filetree_list_dir', {
      floorRoot: 'D:\\Projetos\\Área Café',
      relativePath: 'src',
      showHidden: true,
    });

    const preview: FilePreview = {
      relativePath: 'README.md',
      content: '# Olá',
      truncated: false,
      isBinary: false,
      size: 6,
    };
    mockedInvoke.mockResolvedValueOnce(preview);
    await expect(
      readFilePreview('D:\\Projetos\\Área Café', 'README.md'),
    ).resolves.toEqual(preview);
    expect(mockedInvoke).toHaveBeenLastCalledWith('filetree_read_preview', {
      floorRoot: 'D:\\Projetos\\Área Café',
      relativePath: 'README.md',
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await watchFileTree('ft-1', 'floor-ground', 'D:\\Projetos\\Área Café');
    expect(mockedInvoke).toHaveBeenLastCalledWith('filetree_watch', {
      watchId: 'ft-1',
      floorId: 'floor-ground',
      floorRoot: 'D:\\Projetos\\Área Café',
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await unwatchFileTree('ft-1');
    expect(mockedInvoke).toHaveBeenLastCalledWith('filetree_unwatch', {
      watchId: 'ft-1',
    });

    const unlisten = vi.fn<() => void>();
    const cbRef: { current: ((event: { payload: FileTreeChangedEvent }) => void) | null } = {
      current: null,
    };
    mockedListen.mockImplementationOnce(async (_event, cb) => {
      cbRef.current = cb as (event: { payload: FileTreeChangedEvent }) => void;
      return unlisten;
    });

    const handler = vi.fn();
    const stop = await onFileTreeChanged(handler);
    expect(mockedListen).toHaveBeenCalledWith(
      FILETREE_CHANGED_EVENT,
      expect.any(Function),
    );
    const payload: FileTreeChangedEvent = {
      watchId: 'ft-1',
      floorId: 'floor-ground',
      changedPaths: ['src/index.ts'],
    };
    cbRef.current?.({ payload });
    expect(handler).toHaveBeenCalledWith(payload);
    stop();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
