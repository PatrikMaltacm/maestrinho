import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { BrokerSnapshot, MessageEnvelope } from '../lib/brokerClient';
import {
  applyMentionSelection,
  buildMentionItems,
  filterMentionItems,
  findActiveMentionQuery,
  formatPromptPayloadForPty,
  isTerminalNode,
  parseMentionSlugs,
  resolveComposerTarget,
  type MentionItem,
} from '../lib/composerHelpers';
import { formatErrorMessage } from '../lib/floorHelpers';
import { isNoteError, readNote } from '../lib/notesClient';
import { terminalSessions } from '../lib/terminalSessions';
import type { CanvasNode } from '../types/workspace';
import { IconTooltip } from './IconTooltip';

interface PromptComposerProps {
  floorId: string;
  floorRoot: string;
  nodes: readonly CanvasNode[];
  liftedNodeId: string | null;
  dockedNodeId: string | null;
  focusedNodeId: string | null;
  brokerSnapshot: BrokerSnapshot | null;
  onRefreshBroker: () => Promise<void>;
  onApproveMessage: (messageId: string) => Promise<void>;
  onRejectMessage: (messageId: string) => Promise<void>;
}

function AtIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.6" />
      <path d="M10.6 5.4v3.1a1.9 1.9 0 0 0 3.8 0V8a6.4 6.4 0 1 0-2.5 5.1" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <path d="M2.5 8h11" />
      <path d="M9.5 4l4 4-4 4" />
    </svg>
  );
}

function GateIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function TerminalGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 shrink-0 text-zinc-400"
      aria-hidden="true"
    >
      <path d="M3.5 5l3 3-3 3" />
      <path d="M8.5 11h4" />
    </svg>
  );
}

function NoteGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 shrink-0 text-zinc-400"
      aria-hidden="true"
    >
      <path d="M4 2.5h5.5L12.5 5.5v8H4z" />
      <path d="M6 8h4.5M6 10.5h3" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <path d="M3.5 8.5l3 3 6-6.5" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3 w-3"
      aria-hidden="true"
    >
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 2.5v2.7h-2.7" />
    </svg>
  );
}

export function PromptComposer({
  floorId,
  floorRoot,
  nodes,
  liftedNodeId,
  dockedNodeId,
  focusedNodeId,
  brokerSnapshot,
  onRefreshBroker,
  onApproveMessage,
  onRejectMessage,
}: PromptComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const latestFloorIdRef = useRef(floorId);
  const latestFloorRootRef = useRef(floorRoot);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    latestFloorIdRef.current = floorId;
    latestFloorRootRef.current = floorRoot;
  }, [floorId, floorRoot]);
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const mentionItems = useMemo(() => buildMentionItems(nodes), [nodes]);
  const terminalNodes = useMemo(() => nodes.filter(isTerminalNode), [nodes]);

  const activeQuery = mentionDismissed
    ? null
    : findActiveMentionQuery(text, cursor);
  const filteredItems = useMemo(
    () => (activeQuery ? filterMentionItems(mentionItems, activeQuery.query) : []),
    [activeQuery, mentionItems],
  );
  const mentionOpen = activeQuery !== null && filteredItems.length > 0;
  const safeHighlight =
    filteredItems.length > 0 ? highlightedIndex % filteredItems.length : 0;

  const mentionedSlugs = useMemo(() => parseMentionSlugs(text), [text]);
  const resolvedTarget = useMemo(
    () =>
      resolveComposerTarget(nodes, mentionedSlugs, mentionItems, {
        selectedTargetId,
        liftedNodeId,
        dockedNodeId,
        focusedNodeId,
      }),
    [
      nodes,
      mentionedSlugs,
      mentionItems,
      selectedTargetId,
      liftedNodeId,
      dockedNodeId,
      focusedNodeId,
    ],
  );

  const gatedMessages: MessageEnvelope[] = useMemo(() => {
    if (!brokerSnapshot) {
      return [];
    }
    return brokerSnapshot.messages.filter(
      (msg) => msg.floorId === floorId && msg.ackStatus === 'awaitingApproval',
    );
  }, [brokerSnapshot, floorId]);

  const nodeTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) {
      map.set(node.id, node.title);
    }
    return map;
  }, [nodes]);

  const insertMention = (item: MentionItem) => {
    const query =
      activeQuery ?? {
        start: cursor,
        end: cursor,
        query: '',
      };
    const next = applyMentionSelection(text, query, item.slug);
    setText(next.text);
    setCursor(next.cursor);
    setHighlightedIndex(0);
    setMentionDismissed(false);
    setInlineError(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.cursor, next.cursor);
      }
    });
  };

  const handleOpenMentionPicker = () => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const prefix = text.slice(0, pos);
    const suffix = text.slice(pos);
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
    const inserted = needsSpace ? ' @' : '@';
    const nextText = `${prefix}${inserted}${suffix}`;
    const nextCursor = prefix.length + inserted.length;
    setText(nextText);
    setCursor(nextCursor);
    setMentionDismissed(false);
    setHighlightedIndex(0);
    setGateOpen(false);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleSend = async () => {
    if (sending) {
      return;
    }
    if (!text.trim()) {
      return;
    }

    if (!resolvedTarget) {
      setInlineError('Nenhum terminal disponível neste Floor.');
      return;
    }

    const slugs = parseMentionSlugs(text);
    const mentionedNotes = mentionItems.filter(
      (item) => item.category === 'note' && slugs.includes(item.slug),
    );

    const originFloorId = floorId;
    const originFloorRoot = floorRoot;
    const isStale = () =>
      !mountedRef.current ||
      latestFloorIdRef.current !== originFloorId ||
      latestFloorRootRef.current !== originFloorRoot;

    setSending(true);
    setInlineError(null);
    try {
      const attachedNotes: { slug: string; contentRef: string; content: string }[] = [];
      for (const noteItem of mentionedNotes) {
        if (!noteItem.node.contentRef) {
          setInlineError(`A nota "@${noteItem.slug}" ainda não possui arquivo salvo.`);
          setSending(false);
          return;
        }
        const doc = await readNote(originFloorRoot, noteItem.node.contentRef);
        if (isStale()) {
          return;
        }
        attachedNotes.push({
          slug: noteItem.slug,
          contentRef: doc.contentRef,
          content: doc.content,
        });
      }

      const payload = formatPromptPayloadForPty(text, attachedNotes);
      if (payload === '\r') {
        if (!isStale()) {
          setSending(false);
        }
        return;
      }

      if (isStale()) {
        return;
      }
      const sent = await terminalSessions.writeToNode(resolvedTarget.id, payload);
      if (isStale()) {
        return;
      }
      if (!sent) {
        setInlineError(
          `Terminal "${resolvedTarget.title}" não está em execução.`,
        );
        setSending(false);
        return;
      }

      setText('');
      setCursor(0);
      setMentionDismissed(false);
    } catch (err: unknown) {
      if (isStale()) {
        return;
      }
      setInlineError(
        isNoteError(err) ? err.message : formatErrorMessage(err),
      );
    } finally {
      if (!isStale()) {
        setSending(false);
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      if (mentionOpen) {
        event.preventDefault();
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
        setMentionDismissed(true);
        return;
      }
      if (gateOpen) {
        event.preventDefault();
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
        setGateOpen(false);
        return;
      }
      return;
    }

    if (mentionOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex((idx) => (idx + 1) % filteredItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setHighlightedIndex(
          (idx) => (idx - 1 + filteredItems.length) % filteredItems.length,
        );
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const selected = filteredItems[safeHighlight];
        if (selected) {
          event.preventDefault();
          event.stopPropagation();
          insertMention(selected);
          return;
        }
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void handleSend();
    }
  };

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && (mentionOpen || gateOpen)) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      if (mentionOpen) {
        setMentionDismissed(true);
      } else {
        setGateOpen(false);
      }
    }
  };

  const handleGateAction = async (
    messageId: string,
    action: 'approve' | 'reject',
  ) => {
    setBusyMessageId(messageId);
    setInlineError(null);
    try {
      if (action === 'approve') {
        await onApproveMessage(messageId);
      } else {
        await onRejectMessage(messageId);
      }
    } catch (err: unknown) {
      setInlineError(formatErrorMessage(err));
    } finally {
      setBusyMessageId(null);
    }
  };

  return (
    <div
      data-testid="prompt-composer"
      data-composer-input="true"
      data-composer-overlay-open={mentionOpen || gateOpen ? 'true' : undefined}
      onKeyDown={handleContainerKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      className="pointer-events-auto absolute bottom-3 left-1/2 z-30 w-[min(560px,calc(100%-360px))] min-w-[280px] -translate-x-1/2"
    >
      {/* @mention autocomplete popup */}
      {mentionOpen && (
        <div
          role="listbox"
          aria-label="Menções disponíveis"
          data-testid="composer-mention-popup"
          className="mb-2 max-h-56 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/95 p-1 shadow-2xl backdrop-blur-sm"
        >
          {filteredItems.map((item, index) => {
            const active = index === safeHighlight;
            return (
              <button
                key={item.node.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  insertMention(item);
                }}
                onMouseEnter={() => setHighlightedIndex(index)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  active
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-300 hover:bg-zinc-800/60'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {item.category === 'terminal' ? (
                    <TerminalGlyph />
                  ) : (
                    <NoteGlyph />
                  )}
                  <span className="truncate">{item.node.title}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                  @{item.slug}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Manual gate approval popover */}
      {gateOpen && (
        <div
          data-testid="composer-gate-popover"
          className="mb-2 max-h-64 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/95 p-2 shadow-2xl backdrop-blur-sm"
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-zinc-300">
              Gate manual ({gatedMessages.length})
            </span>
            <button
              type="button"
              title="Atualizar mensagens retidas"
              aria-label="Atualizar mensagens retidas"
              onClick={() => void onRefreshBroker()}
              className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RefreshIcon />
            </button>
          </div>

          {gatedMessages.length === 0 ? (
            <p className="px-1 py-2 text-[11px] text-zinc-500">
              Nenhuma mensagem aguardando aprovação neste Floor.
            </p>
          ) : (
            <div className="space-y-1">
              {gatedMessages.map((msg) => {
                const fromLabel = nodeTitleById.get(msg.from) ?? msg.from;
                const toLabel = nodeTitleById.get(msg.to) ?? msg.to;
                const isBusy = busyMessageId === msg.id;
                return (
                  <div
                    key={msg.id}
                    data-testid={`gated-message-${msg.id}`}
                    className="flex items-start justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[10px] text-zinc-400">
                        {fromLabel} → {toLabel} · {msg.type}
                      </div>
                      <div className="truncate text-xs text-zinc-200">
                        {msg.summary}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        title="Aprovar mensagem"
                        aria-label={`Aprovar mensagem ${msg.id}`}
                        onClick={() => void handleGateAction(msg.id, 'approve')}
                        className="rounded-md p-1.5 text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                      >
                        <CheckIcon />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        title="Rejeitar mensagem"
                        aria-label={`Rejeitar mensagem ${msg.id}`}
                        onClick={() => void handleGateAction(msg.id, 'reject')}
                        className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-rose-300 disabled:opacity-40"
                      >
                        <CloseIcon />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {inlineError && (
        <div
          role="alert"
          className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-zinc-700/80 bg-zinc-900/95 px-2.5 py-1 text-[11px] text-rose-300 shadow-lg"
        >
          <span className="truncate">{inlineError}</span>
          <button
            type="button"
            title="Fechar aviso"
            aria-label="Fechar aviso"
            onClick={() => setInlineError(null)}
            className="text-zinc-500 hover:text-zinc-200"
          >
            <CloseIcon />
          </button>
        </div>
      )}

      {/* Minimalist floating composer bar */}
      <div className="flex items-end gap-1.5 rounded-xl border border-zinc-800/90 bg-zinc-900/90 px-2 py-1.5 shadow-2xl backdrop-blur-sm">
        <IconTooltip
          label={
            gatedMessages.length > 0
              ? `Gate manual (${gatedMessages.length})`
              : 'Gate manual'
          }
          side="top"
        >
          <button
            type="button"
            title={
              gatedMessages.length > 0
                ? `Gate manual: ${gatedMessages.length} aguardando aprovação`
                : 'Gate manual'
            }
            aria-label="Abrir fila de gate manual"
            aria-expanded={gateOpen}
            onClick={() => {
              const next = !gateOpen;
              setGateOpen(next);
              if (next) {
                setMentionDismissed(true);
                void onRefreshBroker();
              }
            }}
            className={`relative flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-[11px] transition ${
              gatedMessages.length > 0
                ? 'text-zinc-100 hover:bg-white/[0.08]'
                : 'text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200'
            }`}
          >
            <GateIcon />
            {gatedMessages.length > 0 && (
              <>
                <span
                  className="h-1.5 w-1.5 rounded-full bg-amber-400"
                  aria-hidden="true"
                />
                <span className="font-mono text-[10px] tabular-nums text-zinc-200">
                  {gatedMessages.length}
                </span>
              </>
            )}
          </button>
        </IconTooltip>

        <IconTooltip label="Mencionar @terminal ou @nota" side="top">
          <button
            type="button"
            title="Mencionar terminal ou nota (@)"
            aria-label="Inserir menção @"
            onClick={handleOpenMentionPicker}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
          >
            <AtIcon />
          </button>
        </IconTooltip>

        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          placeholder="Enviar comando ou mencionar @terminal / @nota"
          aria-label="Prompt Composer"
          onChange={(event) => {
            setText(event.target.value);
            setCursor(event.target.selectionStart ?? event.target.value.length);
            setMentionDismissed(false);
            setHighlightedIndex(0);
            setInlineError(null);
          }}
          onSelect={(event) => {
            setCursor(event.currentTarget.selectionStart ?? text.length);
          }}
          onKeyDown={handleKeyDown}
          className="max-h-24 min-h-[28px] min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-5 text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
        />

        {terminalNodes.length > 0 && (
          <select
            aria-label="Terminal de destino"
            title="Terminal de destino padrão"
            value={resolvedTarget?.id ?? ''}
            onChange={(event) => setSelectedTargetId(event.target.value || null)}
            className="h-7 max-w-[116px] shrink-0 truncate rounded-lg border border-zinc-800 bg-zinc-950/70 px-1.5 font-mono text-[10px] text-zinc-300 transition hover:border-zinc-700 focus:border-zinc-600 focus:outline-none"
          >
            {terminalNodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.title}
              </option>
            ))}
          </select>
        )}

        <IconTooltip label="Enviar (Enter)" side="top">
          <button
            type="button"
            disabled={sending || !text.trim()}
            title="Enviar (Enter)"
            aria-label="Enviar prompt"
            onClick={() => void handleSend()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-950 transition hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            <SendIcon />
          </button>
        </IconTooltip>
      </div>
    </div>
  );
}
