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
    const firstWatchId = mockedWatch.mock.calls[0]?.[0];
    expect(firstWatchId).toMatch(/^filetree-floor-ground-\d+$/);
    unmount();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
    expect(mockedUnwatch).toHaveBeenCalledWith(firstWatchId);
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

    const activeWatchId = mockedWatch.mock.calls[0]?.[0] ?? '';
    expect(activeWatchId).toMatch(/^filetree-floor-1-\d+$/);

    // Trigger event for root file; collapsed `src` must NOT be reloaded.
    emitChanged?.({
      watchId: activeWatchId,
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
      expect(mockedWatch).toHaveBeenCalledWith(
        expect.stringMatching(/^filetree-floor-a-\d+$/),
        'floor-a',
        'D:/repo',
      );
    });
    const watchIdA = mockedWatch.mock.calls[0]?.[0];

    rerender(
      <FileTreeDrawer
        floorId="floor-b"
        floorRoot="D:/repo/.worktrees/b"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockedUnwatch).toHaveBeenCalledWith(watchIdA);
      expect(mockedWatch).toHaveBeenCalledWith(
        expect.stringMatching(/^filetree-floor-b-\d+$/),
        'floor-b',
        'D:/repo/.worktrees/b',
      );
    });
  });

  it('chama unwatch apos watchFileTree resolver se desmontado em voo', async () => {
    let resolveWatch!: () => void;
    mockedWatch.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveWatch = resolve;
        }),
    );

    const { unmount } = render(
      <FileTreeDrawer
        floorId="floor-race"
        floorRoot="D:/repo"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockedWatch).toHaveBeenCalledTimes(1);
    });
    const pendingWatchId = mockedWatch.mock.calls[0]?.[0];
    expect(pendingWatchId).toMatch(/^filetree-floor-race-\d+$/);

    // Unmount before watchFileTree resolves.
    unmount();
    const unwatchCallsBeforeResolve = mockedUnwatch.mock.calls.length;

    resolveWatch();
    await waitFor(() => {
      expect(mockedUnwatch.mock.calls.length).toBeGreaterThan(
        unwatchCallsBeforeResolve,
      );
    });
    expect(mockedUnwatch).toHaveBeenLastCalledWith(pendingWatchId);
  });

  it('preserva raiz e remove apenas diretorio notFound ao alternar showHidden', async () => {
    render(
      <FileTreeDrawer
        floorId="floor-hidden"
        floorRoot="D:/repo"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('src')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'src' }));
    await waitFor(() => {
      expect(screen.getByText('app.ts')).toBeTruthy();
    });

    mockedListDir.mockImplementation(async (_root, rel, hidden) => {
      if (!rel) {
        return hidden
          ? [
              {
                name: '.env',
                relativePath: '.env',
                isDir: false,
                size: 10,
                extension: 'env',
                hasChildren: false,
              },
              rootEntries[1]!,
            ]
          : rootEntries;
      }
      if (rel === 'src') {
        throw { code: 'notFound', message: 'diretório removido' };
      }
      return [];
    });

    fireEvent.click(screen.getByLabelText(/Mostrar arquivos ocultos/i));
    await waitFor(() => {
      expect(screen.getByText('.env')).toBeTruthy();
    });
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
