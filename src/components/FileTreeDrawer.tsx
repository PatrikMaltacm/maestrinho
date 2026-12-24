import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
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
  type FileTreeEntry,
} from '../lib/fileTreeClient';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  RefreshIcon,
} from './Icons';

let nextFileTreeWatchSeq = 0;

interface FileTreeDrawerProps {
  floorId: string;
  floorRoot: string;
  onClose: () => void;
}

export function FileTreeDrawer(props: FileTreeDrawerProps) {
  return (
    <FileTreeDrawerContent
      key={`${props.floorId}:${props.floorRoot}`}
      {...props}
    />
  );
}

function FileTreeDrawerContent({
  floorId,
  floorRoot,
  onClose,
}: FileTreeDrawerProps) {
  const [watchId] = useState(
    () => `filetree-${floorId}-${++nextFileTreeWatchSeq}`,
  );
  const [showHidden, setShowHidden] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [childrenByDir, setChildrenByDir] = useState<
    Record<string, FileTreeEntry[]>
  >({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () => new Set<string>(),
  );
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(
    () => new Set<string>(['']),
  );
  const [treeError, setTreeError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<'connecting' | 'live' | 'offline'>(
    'connecting',
  );
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const mountedRef = useRef(true);
  const listSeqRef = useRef(0);
  const dirSeqRef = useRef<Map<string, number>>(new Map());
  const previewSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandedDirsRef = useRef(expandedDirs);
  const showHiddenRef = useRef(showHidden);
  const selectedPathRef = useRef(selectedPath);

  useEffect(() => {
    expandedDirsRef.current = expandedDirs;
  }, [expandedDirs]);

  useEffect(() => {
    showHiddenRef.current = showHidden;
  }, [showHidden]);

  useEffect(() => {
    selectedPathRef.current = selectedPath;
  }, [selectedPath]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSeqRef.current += 1;
      listSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchDir = useCallback(
    async (relDir: string, hidden: boolean) => {
      const seq = (dirSeqRef.current.get(relDir) ?? 0) + 1;
      dirSeqRef.current.set(relDir, seq);
      setLoadingDirs((prev) => {
        const next = new Set(prev);
        next.add(relDir);
        return next;
      });
      try {
        const entries = await listFileTreeDir(
          floorRoot,
          relDir || null,
          hidden,
        );
        if (!mountedRef.current || dirSeqRef.current.get(relDir) !== seq) {
          return;
        }
        setChildrenByDir((prev) => ({ ...prev, [relDir]: entries }));
        setTreeError(null);
      } catch (err) {
        if (!mountedRef.current || dirSeqRef.current.get(relDir) !== seq) {
          return;
        }
        setTreeError(formatFileTreeError(err));
      } finally {
        if (mountedRef.current && dirSeqRef.current.get(relDir) === seq) {
          setLoadingDirs((prev) => {
            const next = new Set(prev);
            next.delete(relDir);
            return next;
          });
        }
      }
    },
    [floorRoot],
  );

  const loadPreview = useCallback(
    async (relPath: string) => {
      const seq = ++previewSeqRef.current;
      setSelectedPath(relPath);
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const loaded = await readFilePreview(floorRoot, relPath);
        if (!mountedRef.current || seq !== previewSeqRef.current) {
          return;
        }
        setPreview(loaded);
      } catch (err) {
        if (!mountedRef.current || seq !== previewSeqRef.current) {
          return;
        }
        setPreview(null);
        setPreviewError(formatFileTreeError(err));
      } finally {
        if (mountedRef.current && seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [floorRoot],
  );

  // Initial load & reload when showHidden changes.
  useEffect(() => {
    const seq = ++listSeqRef.current;
    let cancelled = false;
    const dirsToLoad = ['', ...Array.from(expandedDirsRef.current)];
    Promise.allSettled(
      dirsToLoad.map(async (relDir) => ({
        relDir,
        entries: await listFileTreeDir(floorRoot, relDir || null, showHidden),
      })),
    ).then((results) => {
      if (cancelled || !mountedRef.current || seq !== listSeqRef.current) {
        return;
      }
      const nextMap: Record<string, FileTreeEntry[]> = {};
      const removedDirs = new Set<string>();
      let firstError: string | null = null;

      results.forEach((result, index) => {
        const relDir = dirsToLoad[index] ?? '';
        if (result.status === 'fulfilled') {
          nextMap[result.value.relDir] = result.value.entries;
        } else {
          if (isFileTreeError(result.reason) && result.reason.code === 'notFound') {
            if (relDir !== '') {
              removedDirs.add(relDir);
            }
          } else if (firstError === null) {
            firstError = formatFileTreeError(result.reason);
          }
        }
      });

      setChildrenByDir((prev) => {
        const merged = { ...prev, ...nextMap };
        for (const removed of removedDirs) {
          delete merged[removed];
        }
        return merged;
      });
      if (removedDirs.size > 0) {
        setExpandedDirs((prev) => {
          const next = new Set(prev);
          for (const removed of removedDirs) {
            next.delete(removed);
          }
          return next;
        });
      }
      setTreeError(firstError);
      setLoadingDirs(new Set());
    });
    return () => {
      cancelled = true;
    };
  }, [floorRoot, showHidden]);

  // Live watcher subscription synced via `filetree:changed`.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void (async () => {
      try {
        unlisten = await onFileTreeChanged((event) => {
          if (
            !active ||
            !mountedRef.current ||
            event.watchId !== watchId ||
            event.floorId !== floorId
          ) {
            return;
          }
          const dirsToRefresh = new Set<string>();
          const currentExpanded = expandedDirsRef.current;
          const currentSelected = selectedPathRef.current;
          let shouldRefreshPreview = false;

          for (const changed of event.changedPaths) {
            const parent = getParentDir(changed);
            if (parent === '' || currentExpanded.has(parent)) {
              dirsToRefresh.add(parent);
            }
            if (currentExpanded.has(changed)) {
              dirsToRefresh.add(changed);
            }
            if (currentSelected && changed === currentSelected) {
              shouldRefreshPreview = true;
            }
          }

          for (const dir of dirsToRefresh) {
            void fetchDir(dir, showHiddenRef.current);
          }
          if (shouldRefreshPreview && currentSelected) {
            void loadPreview(currentSelected);
          }
        });
        if (!active || !mountedRef.current) {
          unlisten();
          return;
        }
        await watchFileTree(watchId, floorId, floorRoot);
        if (!active || !mountedRef.current) {
          void unwatchFileTree(watchId).catch(() => {
            // Ignore teardown failures outside Tauri runtime.
          });
          return;
        }
        setSyncState('live');
      } catch {
        if (active && mountedRef.current) {
          setSyncState('offline');
        }
      }
    })();

    return () => {
      active = false;
      if (unlisten) {
        unlisten();
      }
      void unwatchFileTree(watchId).catch(() => {
        // Ignore teardown failures outside Tauri runtime.
      });
    };
  }, [watchId, floorId, floorRoot, fetchDir, loadPreview]);

  const handleToggleDir = (relPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
        if (!(relPath in childrenByDir)) {
          void fetchDir(relPath, showHidden);
        }
      }
      return next;
    });
  };

  const handleRefreshAll = () => {
    void fetchDir('', showHidden);
    for (const dir of expandedDirs) {
      void fetchDir(dir, showHidden);
    }
    if (selectedPath) {
      void loadPreview(selectedPath);
    }
  };

  const handleCopyPath = async () => {
    if (!selectedPath) {
      return;
    }
    try {
      await navigator.clipboard.writeText(selectedPath);
      setCopiedPath(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopiedPath(false);
        }
      }, 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const normalizedFilter = filterText.trim().toLowerCase();

  const matchesFilterRecursive = (entry: FileTreeEntry): boolean => {
    if (!normalizedFilter) {
      return true;
    }
    if (entry.name.toLowerCase().includes(normalizedFilter)) {
      return true;
    }
    if (entry.isDir) {
      const children = childrenByDir[entry.relativePath] ?? [];
      return children.some(matchesFilterRecursive);
    }
    return false;
  };

  const renderEntries = (dirRel: string, depth: number): ReactNode => {
    const entries = childrenByDir[dirRel] ?? [];
    const filtered = normalizedFilter
      ? entries.filter(matchesFilterRecursive)
      : entries;

    if (filtered.length === 0) {
      if (loadingDirs.has(dirRel)) {
        return (
          <div
            style={{ paddingLeft: `${depth * 12 + 12}px` }}
            className="py-1 text-[11px] text-zinc-500"
          >
            Carregando…
          </div>
        );
      }
      if (dirRel === '') {
        return (
          <div className="px-3 py-4 text-center text-[11px] text-zinc-500">
            {normalizedFilter
              ? 'Nenhum arquivo corresponde ao filtro.'
              : 'Diretório vazio.'}
          </div>
        );
      }
      return null;
    }

    return filtered.map((entry) => {
      const isExpanded = expandedDirs.has(entry.relativePath);
      const isSelected = selectedPath === entry.relativePath;
      const paddingLeft = depth * 12 + 8;

      if (entry.isDir) {
        return (
          <div key={entry.relativePath}>
            <button
              type="button"
              onClick={() => handleToggleDir(entry.relativePath)}
              aria-expanded={isExpanded}
              style={{ paddingLeft: `${paddingLeft}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs text-zinc-300 transition hover:bg-white/[0.05] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-zinc-500">
                {entry.hasChildren || isExpanded ? (
                  isExpanded ? (
                    <ChevronDownIcon className="h-3 w-3" />
                  ) : (
                    <ChevronRightIcon className="h-3 w-3" />
                  )
                ) : null}
              </span>
              {isExpanded ? (
                <FolderOpenIcon className="h-3.5 w-3.5 shrink-0 text-amber-300/90" />
              ) : (
                <FolderIcon className="h-3.5 w-3.5 shrink-0 text-amber-300/75" />
              )}
              <span className="truncate">{entry.name}</span>
            </button>
            {isExpanded && renderEntries(entry.relativePath, depth + 1)}
          </div>
        );
      }

      return (
        <button
          key={entry.relativePath}
          type="button"
          onClick={() => void loadPreview(entry.relativePath)}
          aria-current={isSelected ? 'true' : undefined}
          style={{ paddingLeft: `${paddingLeft + 18}px` }}
          className={`flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-xs transition focus:outline-none focus:ring-1 focus:ring-white/20 ${
            isSelected
              ? 'bg-emerald-500/15 text-emerald-200'
              : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileIcon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span className="truncate">{entry.name}</span>
          </span>
        </button>
      );
    });
  };

  const syncDot =
    syncState === 'live'
      ? 'bg-emerald-400'
      : syncState === 'connecting'
        ? 'bg-amber-400'
        : 'bg-zinc-600';
  const syncLabel =
    syncState === 'live'
      ? 'Sincronização em tempo real ativa'
      : syncState === 'connecting'
        ? 'Conectando watcher…'
        : 'Watcher indisponível (use atualizar)';

  return (
    <aside
      data-testid="filetree-drawer"
      aria-label="Árvore de arquivos do Floor"
      onPointerDown={(event) => event.stopPropagation()}
      className="relative z-20 flex h-full w-80 shrink-0 flex-col border-r border-white/[0.07] bg-zinc-950/95 shadow-2xl"
    >
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            data-testid="filetree-sync-indicator"
            data-sync-state={syncState}
            title={syncLabel}
            aria-label={syncLabel}
            className={`h-2 w-2 shrink-0 rounded-full ${syncDot}`}
          />
          <span className="truncate text-xs font-medium text-zinc-200">
            Arquivos
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleRefreshAll}
            aria-label="Atualizar arquivos"
            title="Atualizar arquivos"
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <RefreshIcon className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar árvore de arquivos"
            title="Fechar árvore de arquivos"
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter + hidden toggle */}
      <div className="shrink-0 space-y-2 border-b border-white/[0.06] px-3 py-2">
        <input
          type="search"
          value={filterText}
          onChange={(event) => setFilterText(event.target.value)}
          placeholder="Filtrar por nome…"
          aria-label="Filtrar arquivos"
          className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/30"
        />
        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-400">
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) => setShowHidden(event.target.checked)}
            className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-emerald-500"
          />
          <span>Mostrar arquivos ocultos</span>
        </label>
      </div>

      {treeError && (
        <div
          role="alert"
          className="mx-2 mt-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
        >
          {treeError}
        </div>
      )}

      {/* Tree listing */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {renderEntries('', 0)}
      </div>

      {/* Read-only preview */}
      {selectedPath && (
        <div
          data-testid="filetree-preview"
          className="flex h-60 shrink-0 flex-col border-t border-white/[0.08] bg-zinc-900/70"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-1.5">
            <span
              title={selectedPath}
              className="min-w-0 truncate font-mono text-[11px] text-zinc-200"
            >
              {selectedPath}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCopyPath()}
                className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                {copiedPath ? 'Copiado!' : 'Copiar'}
              </button>
              <button
                type="button"
                onClick={() => {
                  previewSeqRef.current += 1;
                  setSelectedPath(null);
                  setPreview(null);
                  setPreviewError(null);
                }}
                aria-label="Fechar preview"
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-2.5">
            {previewLoading && !preview && (
              <p className="text-[11px] text-zinc-400">Carregando preview…</p>
            )}
            {previewError && (
              <p role="alert" className="text-[11px] text-rose-300">
                {previewError}
              </p>
            )}
            {preview?.isBinary && (
              <p className="text-[11px] text-amber-200">
                Arquivo binário ({formatFileSize(preview.size)}). Preview de
                texto indisponível.
              </p>
            )}
            {preview && !preview.isBinary && (
              <>
                {preview.truncated && (
                  <p className="mb-2 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-200">
                    Preview truncado em 128 KiB ({formatFileSize(preview.size)}).
                  </p>
                )}
                <pre className="whitespace-pre font-mono text-[11px] leading-relaxed text-zinc-300">
                  {preview.content}
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
