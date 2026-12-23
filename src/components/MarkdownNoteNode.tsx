import { useEffect, useRef, useState } from 'react';
import { IconTooltip } from './IconTooltip';
import { EditIcon, PreviewIcon } from './Icons';
import { resolveFloorCwd } from '../lib/floorHelpers';
import { MarkdownPreview } from '../lib/markdownPreview';
import {
  isNoteError,
  listenNoteUpdated,
  readNote,
  unwatchNote,
  watchNote,
  writeNote,
  type NoteUpdatedEvent,
} from '../lib/notesClient';
import type { CanvasNode, Floor } from '../types/workspace';

export const NOTE_SAVE_DEBOUNCE_MS = 400;

interface MarkdownNoteNodeProps {
  projectRoot: string;
  floor: Floor;
  node: CanvasNode;
}

function formatNoteError(err: unknown): string {
  if (isNoteError(err)) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Falha ao sincronizar nota Markdown.';
}

export function MarkdownNoteNode({
  projectRoot,
  floor,
  node,
}: MarkdownNoteNodeProps) {
  const floorRoot = resolveFloorCwd(projectRoot, floor.workdir);
  const contentRef = node.contentRef ?? '';

  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(Boolean(contentRef));
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>(
    'saved',
  );
  const [error, setError] = useState<string | null>(null);
  const [externalConflict, setExternalConflict] = useState<NoteUpdatedEvent | null>(
    null,
  );

  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedHashRef = useRef<string | null>(null);
  const latestContentRef = useRef('');
  const editVersionRef = useRef(0);

  const clearSaveTimer = () => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!contentRef) {
      return;
    }

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const bootstrap = async () => {
      try {
        const doc = await readNote(floorRoot, contentRef);
        if (cancelled) {
          return;
        }
        latestContentRef.current = doc.content;
        setContent(doc.content);
        lastSavedHashRef.current = doc.hash;
        dirtyRef.current = false;
        setSaveState('saved');
        setError(null);
        setLoading(false);

        // Register listener BEFORE starting watchNote so no early event is missed or leaked.
        const fn = await listenNoteUpdated((event) => {
          if (event.watchId !== node.id) {
            return;
          }
          if (event.hash === lastSavedHashRef.current) {
            return;
          }
          if (dirtyRef.current) {
            // Never overwrite unsaved user edits silently when an agent modifies disk.
            setExternalConflict(event);
            return;
          }
          lastSavedHashRef.current = event.hash;
          latestContentRef.current = event.content;
          editVersionRef.current += 1;
          setContent(event.content);
          setExternalConflict(null);
          setSaveState('saved');
        });
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;

        await watchNote({
          watchId: node.id,
          floorId: floor.id,
          floorRoot,
          contentRef: doc.contentRef,
        });
        if (cancelled) {
          void unwatchNote(node.id).catch(() => undefined);
          return;
        }
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          setSaveState('error');
          setError(formatNoteError(err));
        }
      }
    };

    void bootstrap();

    return () => {
      cancelled = true;
      const hadPendingSave = dirtyRef.current && saveTimerRef.current !== null;
      clearSaveTimer();
      if (hadPendingSave) {
        void writeNote(floorRoot, contentRef, latestContentRef.current).catch(
          () => undefined,
        );
      }
      unlisten?.();
      void unwatchNote(node.id).catch(() => undefined);
    };
  }, [node.id, floor.id, floorRoot, contentRef]);

  const persistNow = async (nextContent: string) => {
    if (!contentRef) {
      return;
    }
    const version = editVersionRef.current;
    setSaveState('saving');
    setError(null);
    try {
      const saved = await writeNote(floorRoot, contentRef, nextContent);
      lastSavedHashRef.current = saved.hash;
      // Only clear dirty/saved state if no newer edit happened while writeNote was in flight.
      if (version === editVersionRef.current) {
        dirtyRef.current = false;
        setSaveState('saved');
        setExternalConflict(null);
      }
    } catch (err) {
      if (version === editVersionRef.current) {
        setSaveState('error');
        setError(formatNoteError(err));
      }
    }
  };

  const handleChange = (nextContent: string) => {
    latestContentRef.current = nextContent;
    editVersionRef.current += 1;
    setContent(nextContent);
    dirtyRef.current = true;
    setSaveState('dirty');
    clearSaveTimer();
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistNow(nextContent);
    }, NOTE_SAVE_DEBOUNCE_MS);
  };

  const displayedError = contentRef
    ? error
    : 'Nota sem arquivo vinculado (contentRef ausente).';

  const statusLabel =
    saveState === 'saving'
      ? 'Salvando…'
      : saveState === 'dirty'
        ? 'Não salvo'
        : saveState === 'error'
          ? 'Erro'
          : 'Salvo';

  return (
    <div
      data-testid={`note-node-${node.id}`}
      data-note-input="true"
      className="flex h-full w-full flex-col bg-zinc-950"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-900/60 px-2 py-1 text-[10px]">
        <div className="flex items-center gap-0.5">
          <IconTooltip label="Editar Markdown" side="bottom">
            <button
              type="button"
              onClick={() => setMode('edit')}
              aria-label="Editar"
              aria-pressed={mode === 'edit'}
              title="Editar Markdown"
              className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                mode === 'edit'
                  ? 'bg-white/[0.09] text-zinc-100'
                  : 'text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'
              }`}
            >
              <EditIcon className="h-3 w-3" />
            </button>
          </IconTooltip>
          <IconTooltip label="Visualizar Preview" side="bottom">
            <button
              type="button"
              onClick={() => setMode('preview')}
              aria-label="Preview"
              aria-pressed={mode === 'preview'}
              title="Visualizar Preview"
              className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                mode === 'preview'
                  ? 'bg-white/[0.09] text-zinc-100'
                  : 'text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'
              }`}
            >
              <PreviewIcon className="h-3 w-3" />
            </button>
          </IconTooltip>
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <span
            title={contentRef}
            className="max-w-[140px] truncate font-mono text-zinc-500"
          >
            {contentRef}
          </span>
          <IconTooltip label={statusLabel} side="bottom">
            <span
              data-testid={`note-status-${node.id}`}
              aria-label={statusLabel}
              title={statusLabel}
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                saveState === 'error'
                  ? 'bg-rose-400'
                  : saveState === 'dirty'
                    ? 'bg-amber-400'
                    : saveState === 'saving'
                      ? 'animate-pulse bg-zinc-400'
                      : 'bg-emerald-400/80'
              }`}
            />
          </IconTooltip>
        </div>
      </div>

      {externalConflict && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-zinc-900 px-2.5 py-1.5 text-[10px] text-zinc-200"
        >
          <span>Arquivo alterado externamente no disco.</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                clearSaveTimer();
                dirtyRef.current = false;
                editVersionRef.current += 1;
                latestContentRef.current = externalConflict.content;
                lastSavedHashRef.current = externalConflict.hash;
                setContent(externalConflict.content);
                setExternalConflict(null);
                setSaveState('saved');
              }}
              className="rounded border border-white/15 bg-white/[0.08] px-2 py-0.5 font-medium text-zinc-100 hover:bg-white/[0.14]"
            >
              Recarregar do disco
            </button>
            <button
              type="button"
              onClick={() => {
                setExternalConflict(null);
                void persistNow(content);
              }}
              className="rounded border border-white/10 bg-transparent px-2 py-0.5 text-zinc-300 hover:bg-white/[0.06]"
            >
              Manter minha versão
            </button>
          </div>
        </div>
      )}

      {displayedError && (
        <div
          role="alert"
          className="shrink-0 border-b border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[10px] text-rose-200"
        >
          {displayedError}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        {loading ? (
          <p className="text-xs text-zinc-500">Carregando nota…</p>
        ) : mode === 'edit' ? (
          <textarea
            aria-label={`Editor da nota ${node.title}`}
            value={content}
            onChange={(event) => handleChange(event.target.value)}
            placeholder="Escreva em Markdown…"
            className="h-full w-full resize-none bg-transparent font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
          />
        ) : (
          <MarkdownPreview markdown={content} />
        )}
      </div>
    </div>
  );
}
