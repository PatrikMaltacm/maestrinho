import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTreeDrawer } from './FileTreeDrawer';
import {
  listFileTreeDir,
  onFileTreeChanged,
  readFilePreview,
  unwatchFileTree,
  watchFileTree,
  type FileTreeChangedEvent,
  type FileTreeEntry,
} from '../lib/fileTreeClient';

vi.mock('../lib/fileTreeClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/fileTreeClient')>(
    '../lib/fileTreeClient',
  );
  return {
    ...actual,
    listFileTreeDir: vi.fn(),
    readFilePreview: vi.fn(),
    watchFileTree: vi.fn(),
    unwatchFileTree: vi.fn(),
    onFileTreeChanged: vi.fn(),
  };
});

const mockedListDir = vi.mocked(listFileTreeDir);
const mockedReadPreview = vi.mocked(readFilePreview);
const mockedWatch = vi.mocked(watchFileTree);
const mockedUnwatch = vi.mocked(unwatchFileTree);
const mockedOnChanged = vi.mocked(onFileTreeChanged);

const rootEntries: FileTreeEntry[] = [
  {
    name: 'src',
    relativePath: 'src',
    isDir: true,
    size: 0,
    extension: null,
    hasChildren: true,
  },
  {
    name: 'README.md',
    relativePath: 'README.md',
    isDir: false,
    size: 18,
    extension: 'md',
    hasChildren: false,
  },
];

const srcEntries: FileTreeEntry[] = [
  {
    name: 'app.ts',
    relativePath: 'src/app.ts',
    isDir: false,
    size: 42,
    extension: 'ts',
    hasChildren: false,
  },
];

describe('FileTreeDrawer', () => {
  let emitChanged: ((event: FileTreeChangedEvent) => void) | null = null;
  let unlistenSpy: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    emitChanged = null;
    unlistenSpy = vi.fn<() => void>();
    mockedWatch.mockResolvedValue(undefined);
    mockedUnwatch.mockResolvedValue(undefined);
    mockedOnChanged.mockImplementation(async (handler) => {
      emitChanged = handler;
      return unlistenSpy;
    });
    mockedListDir.mockImplementation(async (_root, rel) => {
      if (!rel) return rootEntries;
      if (rel === 'src') return srcEntries;
      return [];
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('expande diretorios sob demanda, filtra por nome e exibe preview de arquivo', async () => {
    mockedReadPreview.mockResolvedValueOnce({
      relativePath: 'src/app.ts',
      content: 'export const ok = true;',
      truncated: true,
      isBinary: false,
      size: 200 * 1024,
    });

    const { unmount } = render(
      <FileTreeDrawer
        floorId="floor-ground"
        floorRoot="D:/Projetos/Área Café"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('src')).toBeTruthy();
      expect(screen.getByText('README.md')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByTestId('filetree-sync-indicator').getAttribute('data-sync-state')).toBe('live');
    });

    // Lazy expand `src`
    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    await waitFor(() => {
      expect(screen.getByText('app.ts')).toBeTruthy();
    });
    expect(mockedListDir).toHaveBeenCalledWith(
      'D:/Projetos/Área Café',
      'src',
      false,
    );

    // Preview read-only
    fireEvent.click(screen.getByRole('button', { name: 'app.ts' }));
    await waitFor(() => {
      expect(screen.getByText('export const ok = true;')).toBeTruthy();
    });
    expect(screen.getByText(/truncado em 128 KiB/i)).toBeTruthy();

    // Quick filter
    fireEvent.change(screen.getByLabelText(/Filtrar arquivos/i), {
      target: { value: 'readme' },
    });
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.queryByText('app.ts')).toBeNull();

    // Cleanup unwatch & unlisten on unmount
    unmount();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
    expect(mockedUnwatch).toHaveBeenCalledWith('filetree-floor-ground');
  });

  it('sincroniza apenas diretorios afetados via evento filetree:changed e exibe aviso de binario', async () => {
    mockedReadPreview.mockResolvedValueOnce({
      relativePath: 'logo.png',
      content: '',
      truncated: false,
      isBinary: true,
      size: 4096,
    });

    render(
      <FileTreeDrawer
        floorId="floor-1"
        floorRoot="D:/repo"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('src')).toBeTruthy();
    });
    await waitFor(() => {
      expect(emitChanged).not.toBeNull();
    });

    mockedListDir.mockClear();
    mockedListDir.mockResolvedValueOnce([
      ...rootEntries,
      {
        name: 'logo.png',
        relativePath: 'logo.png',
        isDir: false,
        size: 4096,
        extension: 'png',
        hasChildren: false,
      },
    ]);

    // Trigger event for root file; collapsed `src` must NOT be reloaded.
    emitChanged?.({
      watchId: 'filetree-floor-1',
      floorId: 'floor-1',
      changedPaths: ['logo.png', 'src/nested/ignored-collapsed.ts'],
    });

    await waitFor(() => {
      expect(screen.getByText('logo.png')).toBeTruthy();
    });
    expect(mockedListDir).toHaveBeenCalledTimes(1);
    expect(mockedListDir).toHaveBeenCalledWith('D:/repo', null, false);

    fireEvent.click(screen.getByRole('button', { name: 'logo.png' }));
    await waitFor(() => {
      expect(screen.getByText(/Arquivo binário/i)).toBeTruthy();
    });
  });

  it('descarta watcher antigo e reinicia ao trocar de Floor', async () => {
    const { rerender } = render(
      <FileTreeDrawer
        floorId="floor-a"
        floorRoot="D:/repo"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockedWatch).toHaveBeenCalledWith('filetree-floor-a', 'floor-a', 'D:/repo');
    });

    rerender(
      <FileTreeDrawer
        floorId="floor-b"
        floorRoot="D:/repo/.worktrees/b"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockedUnwatch).toHaveBeenCalledWith('filetree-floor-a');
      expect(mockedWatch).toHaveBeenCalledWith(
        'filetree-floor-b',
        'floor-b',
        'D:/repo/.worktrees/b',
      );
    });
  });
});
