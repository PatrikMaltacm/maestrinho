import { useEffect, useRef, useState } from 'react';
import {
  BAND_COLOR_PRESETS,
  formatBandMemberSummary,
  getBandColorPreset,
  getBandCustomColorStyles,
  validateBandTitle,
} from '../lib/bandHelpers';
import type { Band, BandColor, CanvasNode } from '../types/workspace';
import { IconTooltip } from './IconTooltip';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EditIcon,
  FitIcon,
  MembersIcon,
  PaletteIcon,
  TargetIcon,
} from './Icons';

interface BandLayerProps {
  bands: readonly Band[];
  nodes: readonly CanvasNode[];
  zoom: number;
  onMoveBand: (bandId: string, x: number, y: number) => void;
  onResizeBand: (bandId: string, width: number, height: number) => void;
  onRenameBand: (
    bandId: string,
    title: string,
  ) => { ok: boolean; error?: string } | void;
  onSetBandColor: (
    bandId: string,
    color: BandColor,
  ) => { ok: boolean; error?: string } | void;
  onToggleCollapse: (bandId: string) => void;
  onFitBand: (bandId: string) => void;
  onFocusBand: (band: Band) => void;
  onAssignNode: (bandId: string, nodeId: string) => void;
  onRemoveNode: (bandId: string, nodeId: string) => void;
  onRemoveBand: (bandId: string) => void;
}

type ActivePopover =
  | { bandId: string; kind: 'color' | 'members' }
  | null;

interface BandItemProps {
  band: Band;
  allBands: readonly Band[];
  allNodes: readonly CanvasNode[];
  nodeById: ReadonlyMap<string, CanvasNode>;
  zoom: number;
  activePopover: 'color' | 'members' | null;
  onTogglePopover: (kind: 'color' | 'members') => void;
  onClosePopover: () => void;
  onMoveBand: (bandId: string, x: number, y: number) => void;
  onResizeBand: (bandId: string, width: number, height: number) => void;
  onRenameBand: (
    bandId: string,
    title: string,
  ) => { ok: boolean; error?: string } | void;
  onSetBandColor: (
    bandId: string,
    color: BandColor,
  ) => { ok: boolean; error?: string } | void;
  onToggleCollapse: (bandId: string) => void;
  onFitBand: (bandId: string) => void;
  onFocusBand: (band: Band) => void;
  onAssignNode: (bandId: string, nodeId: string) => void;
  onRemoveNode: (bandId: string, nodeId: string) => void;
  onRemoveBand: (bandId: string) => void;
}

function BandItem({
  band,
  allBands,
  allNodes,
  nodeById,
  zoom,
  activePopover,
  onTogglePopover,
  onClosePopover,
  onMoveBand,
  onResizeBand,
  onRenameBand,
  onSetBandColor,
  onToggleCollapse,
  onFitBand,
  onFocusBand,
  onAssignNode,
  onRemoveNode,
  onRemoveBand,
}: BandItemProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(band.title);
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

  const preset = getBandColorPreset(band.color);
  const customStyle = getBandCustomColorStyles(band.color);

  const memberNodes: CanvasNode[] = [];
  for (const id of band.nodeIds) {
    const node = nodeById.get(id);
    if (node) {
      memberNodes.push(node);
    }
  }
  const memberSet = new Set(band.nodeIds);
  const summary = formatBandMemberSummary(memberNodes);
  const hasMembers = memberNodes.length > 0;

  const startRename = () => {
    suppressBlurRef.current = false;
    setDraftTitle(band.title);
    setRenameError(null);
    setIsEditing(true);
    onClosePopover();
  };

  const cancelRename = () => {
    suppressBlurRef.current = true;
    setDraftTitle(band.title);
    setRenameError(null);
    setIsEditing(false);
  };

  const commitRename = (trigger: 'enter' | 'blur') => {
    if (suppressBlurRef.current) {
      return;
    }
    const validation = validateBandTitle(draftTitle);
    if (!validation.ok) {
      if (trigger === 'enter') {
        setRenameError(validation.error);
      } else {
        cancelRename();
      }
      return;
    }
    if (validation.title === band.title) {
      cancelRename();
      return;
    }
    const result = onRenameBand(band.id, validation.title);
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

  const getOtherBandForNode = (nodeId: string): Band | undefined => {
    return allBands.find(
      (other) => other.id !== band.id && other.nodeIds.includes(nodeId),
    );
  };

  const headerBar = (
    <div
      data-testid={`band-header-${band.id}`}
      style={
        customStyle.headerBgColor
          ? { backgroundColor: customStyle.headerBgColor }
          : undefined
      }
      onDoubleClick={(event) => {
        if (
          isEditing ||
          (event.target as HTMLElement).closest(
            'button, input, [data-band-popover="true"]',
          )
        ) {
          return;
        }
        event.stopPropagation();
        startRename();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        if (
          (event.target as HTMLElement).closest(
            'button, input, [data-band-popover="true"]',
          )
        ) {
          return;
        }
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragState.current = {
          pointerId: event.pointerId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          originX: band.x,
          originY: band.y,
        };
      }}
      onPointerMove={(event) => {
        const drag = dragState.current;
        if (!drag || drag.pointerId !== event.pointerId) {
          return;
        }
        const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
        const dx = (event.clientX - drag.startClientX) / safeZoom;
        const dy = (event.clientY - drag.startClientY) / safeZoom;
        onMoveBand(band.id, drag.originX + dx, drag.originY + dy);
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
      className={`pointer-events-auto relative flex h-9 select-none items-center justify-between gap-2 px-2.5 cursor-grab active:cursor-grabbing ${
        band.collapsed ? 'rounded-xl' : 'rounded-t-xl border-b'
      } ${preset.headerClass}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <IconTooltip
          label={band.collapsed ? 'Expandir Band' : 'Colapsar Band'}
          side="bottom"
        >
          <button
            type="button"
            data-testid={`band-collapse-btn-${band.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCollapse(band.id);
            }}
            aria-label={
              band.collapsed
                ? `Expandir Band ${band.title}`
                : `Colapsar Band ${band.title}`
            }
            aria-expanded={!band.collapsed}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-300 transition hover:bg-white/[0.1] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/25"
          >
            {band.collapsed ? (
              <ChevronRightIcon className="h-3 w-3" />
            ) : (
              <ChevronDownIcon className="h-3 w-3" />
            )}
          </button>
        </IconTooltip>

        <span
          aria-hidden="true"
          style={
            customStyle.dotBgColor
              ? { backgroundColor: customStyle.dotBgColor }
              : undefined
          }
          className={`h-2 w-2 shrink-0 rounded-full ${preset.dotClass}`}
        />

        {isEditing ? (
          <input
            ref={renameInputRef}
            type="text"
            data-testid={`band-rename-input-${band.id}`}
            aria-label={`Novo nome para Band ${band.title}`}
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
            className={`min-w-0 flex-1 rounded border bg-zinc-950/90 px-1.5 py-0.5 text-xs font-semibold text-zinc-100 focus:outline-none ${
              renameError
                ? 'border-rose-400/70 focus:ring-1 focus:ring-rose-400/40'
                : 'border-white/20 focus:ring-1 focus:ring-white/25'
            }`}
          />
        ) : (
          <span
            data-testid={`band-title-${band.id}`}
            className="truncate text-xs font-semibold tracking-tight"
          >
            {band.title}
          </span>
        )}

        <span
          data-testid={`band-summary-${band.id}`}
          className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${preset.badgeClass}`}
        >
          {summary}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {!isEditing && (
          <IconTooltip label="Renomear Band" side="bottom">
            <button
              type="button"
              data-testid={`band-rename-btn-${band.id}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                startRename();
              }}
              aria-label={`Renomear Band ${band.title}`}
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-300/80 transition hover:bg-white/[0.1] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <EditIcon className="h-3 w-3" />
            </button>
          </IconTooltip>
        )}

        <IconTooltip label="Cor do Band" side="bottom">
          <button
            type="button"
            data-testid={`band-color-btn-${band.id}`}
            data-band-popover-trigger={band.id}
            aria-label={`Alterar cor do Band ${band.title}`}
            aria-expanded={activePopover === 'color'}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onTogglePopover('color');
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-300/80 transition hover:bg-white/[0.1] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <PaletteIcon className="h-3.5 w-3.5" />
          </button>
        </IconTooltip>

        <IconTooltip label="Gerenciar membros" side="bottom">
          <button
            type="button"
            data-testid={`band-members-btn-${band.id}`}
            data-band-popover-trigger={band.id}
            aria-label={`Gerenciar membros do Band ${band.title}`}
            aria-expanded={activePopover === 'members'}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onTogglePopover('members');
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-300/80 transition hover:bg-white/[0.1] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <MembersIcon className="h-3.5 w-3.5" />
          </button>
        </IconTooltip>

        <IconTooltip label="Ajustar aos nós" side="bottom">
          <button
            type="button"
            data-testid={`band-fit-btn-${band.id}`}
            disabled={!hasMembers}
            aria-label={`Ajustar Band ${band.title} aos nós`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onFitBand(band.id);
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-300/80 transition hover:bg-white/[0.1] hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-35 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <FitIcon className="h-3 w-3" />
          </button>
        </IconTooltip>

        <IconTooltip label="Focar grupo" side="bottom">
          <button
            type="button"
            data-testid={`band-focus-btn-${band.id}`}
            aria-label={`Focar grupo ${band.title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onFocusBand(band);
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-300/80 transition hover:bg-white/[0.1] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <TargetIcon className="h-3.5 w-3.5" />
          </button>
        </IconTooltip>

        <IconTooltip label="Excluir Band (mantém nós)" side="bottom">
          <button
            type="button"
            data-testid={`band-remove-btn-${band.id}`}
            aria-label={`Excluir Band ${band.title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onRemoveBand(band.id);
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.1] hover:text-rose-300 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </IconTooltip>
      </div>

      {isEditing && renameError && (
        <div
          role="alert"
          data-testid={`band-rename-error-${band.id}`}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute top-10 right-2 left-2 z-30 rounded-md border border-rose-500/30 bg-zinc-950/95 px-2 py-1 text-[10px] text-rose-300 shadow-lg"
        >
          {renameError}
        </div>
      )}

      {activePopover === 'color' && (
        <div
          data-band-popover="true"
          data-testid={`band-color-popover-${band.id}`}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute top-10 right-2 z-30 flex items-center gap-1.5 rounded-lg border border-white/15 bg-zinc-950/95 p-2 shadow-2xl"
        >
          {BAND_COLOR_PRESETS.map((option) => {
            const isActive = band.color === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`band-color-option-${band.id}-${option.id}`}
                aria-label={`Cor ${option.label}`}
                title={option.label}
                aria-pressed={isActive}
                onClick={(event) => {
                  event.stopPropagation();
                  onSetBandColor(band.id, option.id);
                  onClosePopover();
                }}
                className={`h-5 w-5 rounded-full transition hover:scale-110 focus:outline-none focus:ring-1 focus:ring-white/40 ${option.swatchClass} ${
                  isActive ? 'ring-2 ring-white ring-offset-2 ring-offset-zinc-950' : ''
                }`}
              />
            );
          })}
        </div>
      )}

      {activePopover === 'members' && (
        <div
          data-band-popover="true"
          data-testid={`band-members-popover-${band.id}`}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute top-10 right-2 z-30 w-64 rounded-lg border border-white/15 bg-zinc-950/95 p-2 shadow-2xl"
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-zinc-200">
              Membros do Band
            </span>
            <button
              type="button"
              onClick={onClosePopover}
              aria-label="Fechar lista de membros"
              className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          </div>
          {allNodes.length === 0 ? (
            <p className="px-1 py-2 text-[11px] text-zinc-500">
              Nenhum nó neste Floor.
            </p>
          ) : (
            <ul className="max-h-52 space-y-0.5 overflow-y-auto">
              {allNodes.map((node) => {
                const isMember = memberSet.has(node.id);
                const otherBand = isMember
                  ? undefined
                  : getOtherBandForNode(node.id);
                return (
                  <li key={node.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[11px] text-zinc-200 transition hover:bg-white/[0.06]">
                      <input
                        type="checkbox"
                        data-testid={`band-member-toggle-${band.id}-${node.id}`}
                        checked={isMember}
                        onChange={() => {
                          if (isMember) {
                            onRemoveNode(band.id, node.id);
                          } else {
                            onAssignNode(band.id, node.id);
                          }
                        }}
                        className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-900 accent-emerald-400"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {node.title}
                      </span>
                      {otherBand && (
                        <span
                          title={`Atualmente em "${otherBand.title}"`}
                          className="shrink-0 truncate max-w-[80px] rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-[9px] text-zinc-400"
                        >
                          {otherBand.title}
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );

  const hasActiveOverlay = activePopover !== null || isEditing;

  if (band.collapsed) {
    return (
      <section
        data-testid={`band-${band.id}`}
        data-band-id={band.id}
        data-collapsed="true"
        style={{
          transform: `translate3d(${band.x}px, ${band.y}px, 0)`,
          minWidth: 280,
          borderColor: customStyle.containerBorderColor,
        }}
        className={`pointer-events-none absolute top-0 left-0 rounded-xl border shadow-lg shadow-black/40 ${
          hasActiveOverlay ? 'z-40' : 'z-10'
        } ${preset.collapsedClass}`}
      >
        {headerBar}
      </section>
    );
  }

  return (
    <section
      data-testid={`band-${band.id}`}
      data-band-id={band.id}
      data-collapsed="false"
      style={{
        width: band.width,
        height: band.height,
        transform: `translate3d(${band.x}px, ${band.y}px, 0)`,
        borderColor: customStyle.containerBorderColor,
        backgroundColor: customStyle.containerBgColor,
      }}
      className={`pointer-events-none absolute top-0 left-0 rounded-xl border border-dashed ${
        hasActiveOverlay ? 'z-40' : ''
      } ${preset.containerClass}`}
    >
      {headerBar}

      <div
        role="presentation"
        data-testid={`band-resize-${band.id}`}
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
            originW: band.width,
            originH: band.height,
          };
        }}
        onPointerMove={(event) => {
          const resize = resizeState.current;
          if (!resize || resize.pointerId !== event.pointerId) {
            return;
          }
          const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
          const dw = (event.clientX - resize.startClientX) / safeZoom;
          const dh = (event.clientY - resize.startClientY) / safeZoom;
          onResizeBand(band.id, resize.originW + dw, resize.originH + dh);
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
        className="pointer-events-auto absolute right-0 bottom-0 h-5 w-5 cursor-nwse-resize"
        title="Redimensionar Band"
      >
        <span
          className={`absolute right-1.5 bottom-1.5 block h-2.5 w-2.5 border-r-2 border-b-2 ${preset.resizeClass}`}
        />
      </div>
    </section>
  );
}

export function BandLayer({
  bands,
  nodes,
  zoom,
  onMoveBand,
  onResizeBand,
  onRenameBand,
  onSetBandColor,
  onToggleCollapse,
  onFitBand,
  onFocusBand,
  onAssignNode,
  onRemoveNode,
  onRemoveBand,
}: BandLayerProps) {
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const effectivePopover =
    activePopover && bands.some((band) => band.id === activePopover.bandId)
      ? activePopover
      : null;

  useEffect(() => {
    if (!effectivePopover) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setActivePopover(null);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const trigger = target?.closest('[data-band-popover-trigger]');
      if (
        target?.closest('[data-band-popover="true"]') ||
        trigger?.getAttribute('data-band-popover-trigger') ===
          effectivePopover.bandId
      ) {
        return;
      }
      setActivePopover(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [effectivePopover]);

  if (bands.length === 0) {
    return null;
  }

  const nodeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  return (
    <div
      data-testid="band-layer"
      data-band-popover-open={effectivePopover ? 'true' : undefined}
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
    >
      {bands.map((band) => (
        <BandItem
          key={band.id}
          band={band}
          allBands={bands}
          allNodes={nodes}
          nodeById={nodeById}
          zoom={zoom}
          activePopover={
            effectivePopover?.bandId === band.id ? effectivePopover.kind : null
          }
          onTogglePopover={(kind) =>
            setActivePopover((current) =>
              current && current.bandId === band.id && current.kind === kind
                ? null
                : { bandId: band.id, kind },
            )
          }
          onClosePopover={() => setActivePopover(null)}
          onMoveBand={onMoveBand}
          onResizeBand={onResizeBand}
          onRenameBand={onRenameBand}
          onSetBandColor={onSetBandColor}
          onToggleCollapse={onToggleCollapse}
          onFitBand={onFitBand}
          onFocusBand={onFocusBand}
          onAssignNode={onAssignNode}
          onRemoveNode={onRemoveNode}
          onRemoveBand={(bandId) => {
            setActivePopover((current) =>
              current?.bandId === bandId ? null : current,
            );
            onRemoveBand(bandId);
          }}
        />
      ))}
    </div>
  );
}
