import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { validateNodeTitle } from '../lib/canvasNodeHelpers';
import type { CanvasNode } from '../types/workspace';
import { IconTooltip } from './IconTooltip';
import {
  CloseIcon,
  DockIcon,
  EditIcon,
  LiftIcon,
  NoteIcon,
  ProviderIcon,
  RestoreIcon,
  UndockIcon,
} from './Icons';

export interface NodeRenderContext {
  isVisible: boolean;
  isLifted: boolean;
  isDocked: boolean;
  zoom: number;
}

export type NodeContentRenderer = (
  node: CanvasNode,
  context: NodeRenderContext,
) => ReactNode;

interface CanvasNodeCardProps {
  node: CanvasNode;
  zoom: number;
  isVisible: boolean;
  mode: 'canvas' | 'lifted' | 'docked';
  renderContent?: NodeContentRenderer;
  onMove: (nodeId: string, x: number, y: number) => void;
  onResize: (nodeId: string, width: number, height: number) => void;
  onRename?: (
    nodeId: string,
    title: string,
  ) => { ok: boolean; error?: string } | void;
  onToggleLift: (nodeId: string) => void;
  onToggleDock: (nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  onStartCableDrag?: (
    nodeId: string,
    side: 'left' | 'right',
    clientX: number,
    clientY: number,
  ) => void;
}

function getNodeKindLabel(node: CanvasNode): string {
  if (node.kind === 'note') {
    return 'Nota Markdown';
  }
  if (node.provider?.label) {
    return node.kind === 'agent' ? `Agente ${node.provider.label}` : node.provider.label;
  }
  return node.kind === 'agent' ? 'Agente' : 'Terminal';
}

function NodeKindIcon({ node }: { node: CanvasNode }) {
  if (node.kind === 'note') {
    return <NoteIcon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />;
  }
  return (
    <ProviderIcon
      kind={node.provider?.kind ?? (node.kind === 'agent' ? 'agy' : 'shell')}
      className="h-3.5 w-3.5 shrink-0 text-zinc-400"
    />
  );
}

function DefaultNodeContent({ node }: { node: CanvasNode }) {
  return (
    <div className="flex h-full flex-col justify-between p-3 text-xs text-zinc-400">
      <div className="space-y-1">
        <div className="font-mono text-[11px] text-zinc-500">
          {node.kind === 'note'
            ? (node.contentRef ?? 'Nota Markdown (slot #17)')
            : (node.provider?.label ?? 'Sessão de terminal (slot #16)')}
        </div>
        <p className="text-[11px] text-zinc-500">
          Duplo clique no cabeçalho para modo Lift.
        </p>
      </div>
      <div className="font-mono text-[10px] text-zinc-600">
        {Math.round(node.width)} × {Math.round(node.height)}
      </div>
    </div>
  );
}

export function CanvasNodeCard({
  node,
  zoom,
  isVisible,
  mode,
  renderContent,
  onMove,
  onResize,
  onRename,
  onToggleLift,
  onToggleDock,
  onRemove,
  onStartCableDrag,
}: CanvasNodeCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(node.title);
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const suppressBlurRef = useRef(false);

  const dragState = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const resizeState = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originW: number;
    originH: number;
  } | null>(null);

  const isCanvas = mode === 'canvas';
  const isLifted = mode === 'lifted';
  const isDocked = mode === 'docked';
  const effectiveVisible = isVisible || isLifted || isDocked;

  useEffect(() => {
    if (!isEditing) {
      return;
    }
    const input = renameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [isEditing]);

  const startRename = () => {
    if (!onRename) {
      return;
    }
    suppressBlurRef.current = false;
    setDraftTitle(node.title);
    setRenameError(null);
    setIsEditing(true);
  };

  const cancelRename = () => {
    suppressBlurRef.current = true;
    setDraftTitle(node.title);
    setRenameError(null);
    setIsEditing(false);
  };

  const commitRename = (trigger: 'enter' | 'blur') => {
    if (suppressBlurRef.current) {
      return;
    }
    const validation = validateNodeTitle(draftTitle);
    if (!validation.ok) {
      if (trigger === 'enter') {
        setRenameError(validation.error);
      } else {
        cancelRename();
      }
      return;
    }
    if (validation.title === node.title) {
      cancelRename();
      return;
    }
    const result = onRename?.(node.id, validation.title);
    if (result && !result.ok) {
      if (trigger === 'enter') {
        setRenameError(result.error ?? 'Nome inválido.');
      } else {
        cancelRename();
      }
      return;
    }
    suppressBlurRef.current = true;
    setRenameError(null);
    setIsEditing(false);
  };

  const containerClass = isCanvas
    ? 'absolute top-0 left-0 flex flex-col rounded-xl border border-white/10 bg-zinc-900/95 shadow-xl shadow-black/50'
    : 'flex h-full w-full flex-col overflow-hidden rounded-xl border border-white/20 bg-zinc-900 shadow-2xl';

  const containerStyle = isCanvas
    ? {
        width: node.width,
        height: node.height,
        transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
      }
    : undefined;

  return (
    <article
      data-testid={`canvas-node-${node.id}`}
      data-node-id={node.id}
      data-culled={effectiveVisible ? 'false' : 'true'}
      style={containerStyle}
      className={containerClass}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header
        data-testid={`canvas-node-header-${node.id}`}
        onDoubleClick={(event) => {
          if (
            isEditing ||
            (event.target as HTMLElement).closest('button, input')
          ) {
            return;
          }
          onToggleLift(node.id);
        }}
        onPointerDown={(event) => {
          if (!isCanvas || event.button !== 0) {
            return;
          }
          if ((event.target as HTMLElement).closest('button, input')) {
            return;
          }
          event.stopPropagation();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          dragState.current = {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            originX: node.x,
            originY: node.y,
          };
        }}
        onPointerMove={(event) => {
          const drag = dragState.current;
          if (!drag || drag.pointerId !== event.pointerId) {
            return;
          }
          const safeZoom = zoom > 0 ? zoom : 1;
          const dx = (event.clientX - drag.startClientX) / safeZoom;
          const dy = (event.clientY - drag.startClientY) / safeZoom;
          onMove(node.id, drag.originX + dx, drag.originY + dy);
        }}
        onPointerUp={(event) => {
          if (dragState.current?.pointerId === event.pointerId) {
            dragState.current = null;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          dragState.current = null;
        }}
        className={`relative flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950/70 px-2.5 ${
          isCanvas ? 'rounded-t-xl cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            title={getNodeKindLabel(node)}
            aria-label={getNodeKindLabel(node)}
            className="inline-flex shrink-0 items-center justify-center"
          >
            <NodeKindIcon node={node} />
          </span>
          {isEditing ? (
            <input
              ref={renameInputRef}
              type="text"
              data-testid={`canvas-node-rename-input-${node.id}`}
              aria-label={`Novo nome para ${node.title}`}
              aria-invalid={renameError ? 'true' : undefined}
              value={draftTitle}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onChange={(event) => {
                setDraftTitle(event.target.value);
                setRenameError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.stopPropagation();
                  commitRename('enter');
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRename();
                }
              }}
              onBlur={() => commitRename('blur')}
              className={`min-w-0 flex-1 rounded border bg-zinc-900 px-1.5 py-0.5 text-xs font-medium text-zinc-100 focus:outline-none ${
                renameError
                  ? 'border-rose-400/70 focus:ring-1 focus:ring-rose-400/40'
                  : 'border-white/20 focus:ring-1 focus:ring-white/25'
              }`}
            />
          ) : (
            <span className="truncate text-xs font-medium text-zinc-100">
              {node.title}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {onRename && !isEditing && (
            <IconTooltip label="Renomear" side="bottom">
              <button
                type="button"
                data-testid={`canvas-node-rename-btn-${node.id}`}
                onPointerDown={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  startRename();
                }}
                aria-label={`Renomear ${node.title}`}
                title="Renomear"
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <EditIcon className="h-3.5 w-3.5" />
              </button>
            </IconTooltip>
          )}
          <IconTooltip
            label={isLifted ? 'Restaurar (Esc)' : 'Modo Lift'}
            side="bottom"
          >
            <button
              type="button"
              onClick={() => onToggleLift(node.id)}
              aria-label={
                isLifted ? `Restaurar ${node.title}` : `Focar ${node.title}`
              }
              title={isLifted ? 'Voltar ao canvas (Esc)' : 'Modo Lift'}
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              {isLifted ? (
                <RestoreIcon className="h-3.5 w-3.5" />
              ) : (
                <LiftIcon className="h-3.5 w-3.5" />
              )}
            </button>
          </IconTooltip>
          <IconTooltip
            label={isDocked ? 'Voltar ao canvas' : 'Docar na lateral'}
            side="bottom"
          >
            <button
              type="button"
              onClick={() => onToggleDock(node.id)}
              aria-label={
                isDocked ? `Desdocar ${node.title}` : `Docar ${node.title}`
              }
              title={isDocked ? 'Voltar ao canvas' : 'Docar na lateral'}
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              {isDocked ? (
                <UndockIcon className="h-3.5 w-3.5" />
              ) : (
                <DockIcon className="h-3.5 w-3.5" />
              )}
            </button>
          </IconTooltip>
          <IconTooltip label="Remover nó" side="bottom">
            <button
              type="button"
              onClick={() => onRemove(node.id)}
              aria-label={`Remover nó ${node.title}`}
              title="Remover nó"
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition hover:bg-white/[0.06] hover:text-rose-300 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </IconTooltip>
        </div>

        {isEditing && renameError && (
          <div
            role="alert"
            data-testid={`canvas-node-rename-error-${node.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            className="absolute top-10 right-2 left-2 z-30 rounded-md border border-rose-500/30 bg-zinc-950/95 px-2 py-1 text-[10px] text-rose-300 shadow-lg"
          >
            {renameError}
          </div>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-hidden rounded-b-xl">
        {effectiveVisible ? (
          renderContent ? (
            (renderContent(node, {
              isVisible: effectiveVisible,
              isLifted,
              isDocked,
              zoom,
            }) ?? <DefaultNodeContent node={node} />)
          ) : (
            <DefaultNodeContent node={node} />
          )
        ) : (
          <div className="flex h-full items-center justify-center text-[10px] text-zinc-600">
            offscreen
          </div>
        )}
      </div>

      {isCanvas && onStartCableDrag && (
        <>
          <button
            type="button"
            data-testid={`node-port-${node.id}-left`}
            data-port-node-id={node.id}
            data-port-side="left"
            aria-label={`Conectar porta esquerda de ${node.title}`}
            title="Arraste para conectar"
            onPointerDown={(event) => {
              if (event.button !== 0) {
                return;
              }
              event.stopPropagation();
              onStartCableDrag(node.id, 'left', event.clientX, event.clientY);
            }}
            className="absolute top-1/2 -left-2 z-20 h-3.5 w-3.5 -translate-y-1/2 cursor-crosshair rounded-full border border-zinc-500/80 bg-zinc-950 transition hover:scale-110 hover:border-zinc-200"
          />
          <button
            type="button"
            data-testid={`node-port-${node.id}-right`}
            data-port-node-id={node.id}
            data-port-side="right"
            aria-label={`Conectar porta direita de ${node.title}`}
            title="Arraste para conectar"
            onPointerDown={(event) => {
              if (event.button !== 0) {
                return;
              }
              event.stopPropagation();
              onStartCableDrag(node.id, 'right', event.clientX, event.clientY);
            }}
            className="absolute top-1/2 -right-2 z-20 h-3.5 w-3.5 -translate-y-1/2 cursor-crosshair rounded-full border border-zinc-500/80 bg-zinc-950 transition hover:scale-110 hover:border-zinc-200"
          />
        </>
      )}

      {isCanvas && (
        <div
          role="presentation"
          data-testid={`canvas-node-resize-${node.id}`}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            event.stopPropagation();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            resizeState.current = {
              pointerId: event.pointerId,
              startClientX: event.clientX,
              startClientY: event.clientY,
              originW: node.width,
              originH: node.height,
            };
          }}
          onPointerMove={(event) => {
            const resize = resizeState.current;
            if (!resize || resize.pointerId !== event.pointerId) {
              return;
            }
            const safeZoom = zoom > 0 ? zoom : 1;
            const dw = (event.clientX - resize.startClientX) / safeZoom;
            const dh = (event.clientY - resize.startClientY) / safeZoom;
            onResize(node.id, resize.originW + dw, resize.originH + dh);
          }}
          onPointerUp={(event) => {
            if (resizeState.current?.pointerId === event.pointerId) {
              resizeState.current = null;
              event.currentTarget.releasePointerCapture?.(event.pointerId);
            }
          }}
          onPointerCancel={() => {
            resizeState.current = null;
          }}
          className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize"
          title="Redimensionar"
        >
          <span className="absolute right-1 bottom-1 block h-2 w-2 border-r-2 border-b-2 border-zinc-600" />
        </div>
      )}
    </article>
  );
}
