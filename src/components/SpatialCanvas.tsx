import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  centerCameraOnWorldPoint,
  computeNodesBounds,
  fitBoundsToViewport,
  getVisibleWorldBounds,
  isNodeVisible,
  screenToWorld,
  zoomAtPoint,
  ZOOM_STEP,
  type ViewportSize,
} from '../lib/canvasMath';
import {
  buildBandId,
  DEFAULT_BAND_HEIGHT,
  DEFAULT_BAND_WIDTH,
  findNodesInsideBand,
  getFloorBands,
} from '../lib/bandHelpers';
import type { EdgeTraffic } from '../lib/cableGraph';
import { resolveFloorCwd } from '../lib/floorHelpers';
import {
  type ProviderDescriptor,
  type ProviderInfo,
} from '../lib/providersClient';
import type { AgentRole } from '../lib/rolesClient';
import type { Band, CameraState, CanvasNode, Floor } from '../types/workspace';
import { AgyStatusBadge } from './AgyStatusBadge';
import { CableLayer, type CableDraft } from './CableLayer';
import { CanvasMinimap } from './CanvasMinimap';
import {
  CanvasNodeCard,
  type NodeContentRenderer,
} from './CanvasNodeCard';
import { CreateTerminalModal } from './CreateTerminalModal';
import { IconTooltip } from './IconTooltip';
import {
  AgyIcon,
  BandIcon,
  CloseIcon,
  FileTreeIcon,
  FitIcon,
  MinusIcon,
  NoteIcon,
  PlusIcon,
  ResetViewIcon,
  RoleIcon,
  TerminalIcon,
} from './Icons';
import { ProviderMenu } from './ProviderMenu';

interface SpatialCanvasProps {
  projectRoot: string;
  floor: Floor;
  error: string | null;
  liftedNodeId: string | null;
  dockedNodeId: string | null;
  selectedEdgeId?: string | null;
  edgeTraffic?: Readonly<Record<string, EdgeTraffic>>;
  providers?: readonly ProviderInfo[];
  providersLoading?: boolean;
  roles?: readonly AgentRole[];
  onRefreshProviders?: () => void;
  onOpenRoles?: () => void;
  fileTreeOpen?: boolean;
  onToggleFileTree?: () => void;
  renderNodeContent?: NodeContentRenderer;
  overlayLayer?: ReactNode;
  floatingLayer?: ReactNode;
  onDismissError: () => void;
  onCameraChange: (camera: CameraState) => void;
  onAddNode: (node: CanvasNode) => void;
  onAddBand?: (band: Band) => void;
  onCreateNote?: (suggestedNode: CanvasNode) => void;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onResizeNode: (nodeId: string, width: number, height: number) => void;
  onRenameNode?: (
    nodeId: string,
    title: string,
  ) => { ok: boolean; error?: string } | void;
  onRemoveNode: (nodeId: string) => void;
  onAddCableEdge?: (sourceNodeId: string, targetNodeId: string) => void;
  onRemoveCableEdge?: (edgeId: string) => void;
  onToggleCableDirection?: (edgeId: string) => void;
  onToggleCableManualGate?: (edgeId: string) => void;
  onSelectEdge?: (edgeId: string | null) => void;
  onSetLiftedNode: (nodeId: string | null) => void;
  onSetDockedNode: (nodeId: string | null) => void;
  onToggleLiftNode: (nodeId: string) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.isContentEditable ||
    target.closest(
      'input, textarea, select, [contenteditable="true"], [data-terminal-input="true"], [data-composer-input="true"]',
    )
  ) {
    return true;
  }
  return false;
}

function createPlaceholderNode(
  kind: CanvasNode['kind'],
  camera: CameraState,
  viewport: ViewportSize,
  existingCount: number,
  descriptor?: ProviderDescriptor,
  customTitle?: string,
  roleId?: string | null,
): CanvasNode {
  const center = screenToWorld(
    { x: viewport.width / 2, y: viewport.height / 2 },
    camera,
  );
  const offset = (existingCount % 5) * 28;
  const width = kind === 'note' ? 300 : 680;
  const height = kind === 'note' ? 220 : 440;
  const idSlug = descriptor?.id ?? kind;
  const id = `node-${idSlug}-${Date.now()}-${existingCount}`;
  const title =
    customTitle ??
    (kind === 'note'
      ? `Nota ${existingCount + 1}`
      : `${descriptor?.shortLabel ?? 'Shell'} ${existingCount + 1}`);
  const provider =
    kind === 'note' || !descriptor
      ? null
      : {
          kind: descriptor.kind,
          label: descriptor.label,
          command: null,
          args: [],
          env: {},
        };
  const metadata: Record<string, string> =
    kind === 'note' || !descriptor ? {} : { providerId: descriptor.id };

  return {
    id,
    title,
    kind,
    x: Math.round(center.x - width / 2 + offset),
    y: Math.round(center.y - height / 2 + offset),
    width,
    height,
    provider,
    contentRef: kind === 'note' ? `notes/${id}.md` : null,
    roleId: kind === 'note' ? null : (roleId ?? null),
    metadata,
  };
}

export function SpatialCanvas({
  projectRoot,
  floor,
  error,
  liftedNodeId,
  dockedNodeId,
  selectedEdgeId = null,
  edgeTraffic = {},
  providers = [],
  providersLoading = false,
  roles = [],
  onRefreshProviders,
  onOpenRoles,
  fileTreeOpen = false,
  onToggleFileTree,
  renderNodeContent,
  overlayLayer,
  floatingLayer,
  onDismissError,
  onCameraChange,
  onAddNode,
  onAddBand,
  onCreateNote,
  onMoveNode,
  onResizeNode,
  onRenameNode,
  onRemoveNode,
  onAddCableEdge,
  onRemoveCableEdge,
  onToggleCableDirection,
  onToggleCableManualGate,
  onSelectEdge,
  onSetLiftedNode,
  onSetDockedNode,
  onToggleLiftNode,
}: SpatialCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<ViewportSize>({
    width: 1200,
    height: 720,
  });
  const [spacePressed, setSpacePressed] = useState(false);
  const [cableDraft, setCableDraft] = useState<CableDraft | null>(null);
  const [createTerminalProviderId, setCreateTerminalProviderId] = useState<
    string | null
  >(null);

  const panState = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const activeCwd = resolveFloorCwd(projectRoot, floor.workdir);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    const measure = () => {
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        setViewport({
          width: element.clientWidth,
          height: element.clientHeight,
        });
      }
    };
    measure();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }

      if (event.key === 'Escape') {
        if (
          document.querySelector('[data-composer-overlay-open="true"]') ||
          document.querySelector('[data-band-popover-open="true"]')
        ) {
          return;
        }
        if (cableDraft) {
          setCableDraft(null);
          return;
        }
        if (selectedEdgeId && onSelectEdge) {
          onSelectEdge(null);
          return;
        }
        if (liftedNodeId) {
          onSetLiftedNode(null);
          return;
        }
        if (dockedNodeId) {
          onSetDockedNode(null);
          return;
        }
      }

      if (isEditableTarget(event.target)) {
        return;
      }

      if (event.code === 'Space' && !event.repeat) {
        setSpacePressed(true);
        return;
      }

      const mod = event.ctrlKey || event.metaKey;
      if (mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        onCameraChange(
          zoomAtPoint(
            floor.camera,
            { x: viewport.width / 2, y: viewport.height / 2 },
            floor.camera.zoom * ZOOM_STEP,
          ),
        );
      } else if (mod && event.key === '-') {
        event.preventDefault();
        onCameraChange(
          zoomAtPoint(
            floor.camera,
            { x: viewport.width / 2, y: viewport.height / 2 },
            floor.camera.zoom / ZOOM_STEP,
          ),
        );
      } else if (mod && event.key === '0') {
        event.preventDefault();
        onCameraChange({ x: 0, y: 0, zoom: 1 });
      } else if (event.shiftKey && event.key === '1') {
        const bounds = computeNodesBounds(floor.nodes);
        if (bounds) {
          event.preventDefault();
          onCameraChange(fitBoundsToViewport(bounds, viewport));
        }
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        setSpacePressed(false);
      }
    };

    const handleBlur = () => {
      setSpacePressed(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    cableDraft,
    dockedNodeId,
    floor.camera,
    floor.nodes,
    liftedNodeId,
    onCameraChange,
    onSelectEdge,
    onSetDockedNode,
    onSetLiftedNode,
    selectedEdgeId,
    viewport,
  ]);

  useEffect(() => {
    if (!cableDraft) {
      return;
    }

    const handleMove = (event: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      const currentWorld = screenToWorld(
        {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        },
        floor.camera,
      );
      setCableDraft((prev) => (prev ? { ...prev, currentWorld } : null));
    };

    const handleUp = (event: PointerEvent) => {
      const hitEl =
        typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(event.clientX, event.clientY)
          : null;
      const targetPort = (hitEl ?? (event.target as Element | null))?.closest?.(
        '[data-port-node-id]',
      );
      const targetNodeId = targetPort?.getAttribute('data-port-node-id');
      if (targetNodeId && onAddCableEdge) {
        onAddCableEdge(cableDraft.sourceNodeId, targetNodeId);
      }
      setCableDraft(null);
    };

    const handleCancel = () => {
      setCableDraft(null);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('blur', handleCancel);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('blur', handleCancel);
    };
  }, [cableDraft, floor.camera, onAddCableEdge]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    const handleNativeWheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        onCameraChange(
          zoomAtPoint(
            floor.camera,
            {
              x: event.clientX - rect.left,
              y: event.clientY - rect.top,
            },
            floor.camera.zoom * factor,
          ),
        );
        return;
      }

      // Let terminals, markdown notes, and composer scroll independently without panning the canvas.
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          '[data-terminal-input="true"], [data-note-input="true"], [data-composer-input="true"]',
        )
      ) {
        return;
      }

      onCameraChange({
        x: floor.camera.x - event.deltaX,
        y: floor.camera.y - event.deltaY,
        zoom: floor.camera.zoom,
      });
    };

    // Must be passive: false so preventDefault blocks native WebView2 Ctrl+wheel zoom.
    element.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleNativeWheel);
  }, [floor.camera, onCameraChange]);

  const visibleBounds = useMemo(
    () => getVisibleWorldBounds(floor.camera, viewport),
    [floor.camera, viewport],
  );

  const liftedNode = liftedNodeId
    ? floor.nodes.find((node) => node.id === liftedNodeId)
    : undefined;
  const dockedNode = dockedNodeId
    ? floor.nodes.find((node) => node.id === dockedNodeId)
    : undefined;

  const gridSpacing = Math.max(12, 24 * floor.camera.zoom);

  const handleZoomBy = (factor: number) => {
    onCameraChange(
      zoomAtPoint(
        floor.camera,
        { x: viewport.width / 2, y: viewport.height / 2 },
        floor.camera.zoom * factor,
      ),
    );
  };

  const handleFit = () => {
    const bounds = computeNodesBounds(floor.nodes);
    if (!bounds) {
      onCameraChange({ x: 0, y: 0, zoom: 1 });
      return;
    }
    onCameraChange(fitBoundsToViewport(bounds, viewport));
  };

  const handleToggleDock = (nodeId: string) => {
    onSetDockedNode(dockedNodeId === nodeId ? null : nodeId);
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-zinc-950">
      <div
        ref={containerRef}
        data-testid="spatial-canvas"
        onPointerDown={(event) => {
          const isMiddleButton = event.button === 1;
          const isSpacePan = spacePressed && event.button === 0;
          const isBackgroundDrag =
            event.button === 0 && event.target === event.currentTarget;
          if (isBackgroundDrag) {
            onSelectEdge?.(null);
          }
          if (!isMiddleButton && !isSpacePan && !isBackgroundDrag) {
            return;
          }
          event.preventDefault();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          panState.current = {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            originX: floor.camera.x,
            originY: floor.camera.y,
          };
        }}
        onPointerMove={(event) => {
          const pan = panState.current;
          if (!pan || pan.pointerId !== event.pointerId) {
            return;
          }
          onCameraChange({
            x: pan.originX + (event.clientX - pan.startClientX),
            y: pan.originY + (event.clientY - pan.startClientY),
            zoom: floor.camera.zoom,
          });
        }}
        onPointerUp={(event) => {
          if (panState.current?.pointerId === event.pointerId) {
            panState.current = null;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          panState.current = null;
        }}
        style={{
          backgroundImage:
            'radial-gradient(rgba(63, 63, 70, 0.5) 1px, transparent 1px)',
          backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
          backgroundPosition: `${floor.camera.x}px ${floor.camera.y}px`,
        }}
        className={`relative min-w-0 flex-1 overflow-hidden select-none ${
          spacePressed ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
        }`}
      >
        <div
          data-testid="canvas-world"
          style={{
            transform: `translate3d(${floor.camera.x}px, ${floor.camera.y}px, 0) scale(${floor.camera.zoom})`,
            transformOrigin: '0 0',
          }}
          className="pointer-events-none absolute top-0 left-0"
        >
          {overlayLayer}
          <CableLayer
            nodes={floor.nodes}
            edges={floor.edges}
            selectedEdgeId={selectedEdgeId}
            edgeTraffic={edgeTraffic}
            draft={cableDraft}
            onSelectEdge={(edgeId) => onSelectEdge?.(edgeId)}
            onToggleDirection={(edgeId) => onToggleCableDirection?.(edgeId)}
            onToggleManualGate={(edgeId) => onToggleCableManualGate?.(edgeId)}
            onRemoveEdge={(edgeId) => onRemoveCableEdge?.(edgeId)}
          />
          <div className="pointer-events-auto">
            {floor.nodes
              .filter((node) => node.id !== dockedNodeId && node.id !== liftedNodeId)
              .map((node) => (
                <CanvasNodeCard
                  key={node.id}
                  node={node}
                  zoom={floor.camera.zoom}
                  isVisible={isNodeVisible(node, visibleBounds)}
                  mode="canvas"
                  renderContent={renderNodeContent}
                  onMove={onMoveNode}
                  onResize={onResizeNode}
                  onRename={onRenameNode}
                  onToggleLift={onToggleLiftNode}
                  onToggleDock={handleToggleDock}
                  onRemove={onRemoveNode}
                  onStartCableDrag={
                    onAddCableEdge
                      ? (nodeId, side, clientX, clientY) => {
                          const rect =
                            containerRef.current?.getBoundingClientRect();
                          const currentWorld = rect
                            ? screenToWorld(
                                {
                                  x: clientX - rect.left,
                                  y: clientY - rect.top,
                                },
                                floor.camera,
                              )
                            : { x: node.x, y: node.y };
                          setCableDraft({
                            sourceNodeId: nodeId,
                            side,
                            currentWorld,
                          });
                        }
                      : undefined
                  }
                />
              ))}
          </div>
        </div>

        {/* Top-center floating Maestri icon toolbar */}
        <div
          aria-label="Barra de ferramentas do canvas"
          data-testid="canvas-top-toolbar"
          onPointerDown={(event) => event.stopPropagation()}
          className="pointer-events-auto absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-white/10 bg-zinc-900/90 p-1 shadow-2xl backdrop-blur-sm"
        >
          <IconTooltip label="Novo terminal agy" side="bottom">
            <button
              type="button"
              onClick={() => setCreateTerminalProviderId('agy')}
              aria-label="Novo terminal agy"
              title="Novo terminal agy"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <AgyIcon className="h-3.5 w-3.5" />
            </button>
          </IconTooltip>
          <IconTooltip label="Novo terminal Shell" side="bottom">
            <button
              type="button"
              onClick={() => setCreateTerminalProviderId('shell')}
              aria-label="Novo terminal Shell"
              title="Novo terminal Shell"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <TerminalIcon className="h-3.5 w-3.5" />
            </button>
          </IconTooltip>
          <ProviderMenu
            providers={providers}
            loading={providersLoading}
            onRefreshProviders={onRefreshProviders}
            onSelectProvider={(descriptor) =>
              setCreateTerminalProviderId(descriptor.id)
            }
          />
          <IconTooltip label="Nova nota Markdown" side="bottom">
            <button
              type="button"
              onClick={() => {
                const suggested = createPlaceholderNode(
                  'note',
                  floor.camera,
                  viewport,
                  floor.nodes.length,
                );
                if (onCreateNote) {
                  onCreateNote(suggested);
                } else {
                  onAddNode(suggested);
                }
              }}
              aria-label="Nova nota Markdown"
              title="Nova nota Markdown"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <NoteIcon className="h-3.5 w-3.5" />
            </button>
          </IconTooltip>
          {onAddBand && (
            <IconTooltip label="Novo Band" side="bottom">
              <button
                type="button"
                data-testid="add-band-btn"
                onClick={() => {
                  const bands = getFloorBands(floor);
                  const center = screenToWorld(
                    { x: viewport.width / 2, y: viewport.height / 2 },
                    floor.camera,
                  );
                  const offset = (bands.length % 5) * 28;
                  const x = Math.round(center.x - DEFAULT_BAND_WIDTH / 2 + offset);
                  const y = Math.round(center.y - DEFAULT_BAND_HEIGHT / 2 + offset);
                  const claimedIds = new Set(
                    bands.flatMap((band) => band.nodeIds),
                  );
                  const enclosed = findNodesInsideBand(
                    {
                      x,
                      y,
                      width: DEFAULT_BAND_WIDTH,
                      height: DEFAULT_BAND_HEIGHT,
                    },
                    floor.nodes,
                    claimedIds,
                  );
                  onAddBand({
                    id: buildBandId(bands.map((band) => band.id)),
                    title: `Band ${bands.length + 1}`,
                    color: 'zinc',
                    x,
                    y,
                    width: DEFAULT_BAND_WIDTH,
                    height: DEFAULT_BAND_HEIGHT,
                    collapsed: false,
                    nodeIds: enclosed.map((node) => node.id),
                  });
                }}
                aria-label="Novo Band"
                title="Novo Band"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <BandIcon className="h-3.5 w-3.5" />
              </button>
            </IconTooltip>
          )}
          {onOpenRoles && (
            <IconTooltip label="Roles & Instruções" side="bottom">
              <button
                type="button"
                data-testid="open-roles-btn"
                onClick={onOpenRoles}
                aria-label="Roles & Instruções"
                title="Roles & Instruções"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <RoleIcon className="h-3.5 w-3.5" />
              </button>
            </IconTooltip>
          )}
          {onToggleFileTree && (
            <IconTooltip label="Arquivos (File Tree)" side="bottom">
              <button
                type="button"
                data-testid="toggle-filetree-btn"
                onClick={onToggleFileTree}
                aria-label="Arquivos"
                aria-pressed={fileTreeOpen}
                title="Arquivos (File Tree)"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition focus:outline-none focus:ring-1 focus:ring-white/20 ${
                  fileTreeOpen
                    ? 'bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                    : 'text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-50'
                }`}
              >
                <FileTreeIcon className="h-3.5 w-3.5" />
              </button>
            </IconTooltip>
          )}

          <span className="mx-1 h-4 w-px bg-white/10" aria-hidden="true" />

          <AgyStatusBadge
            providers={providers}
            loading={providersLoading}
            onRefresh={onRefreshProviders}
            tooltipSide="bottom"
          />

          <span className="mx-1 h-4 w-px bg-white/10" aria-hidden="true" />

          <div
            aria-label="Controles de zoom"
            className="flex items-center gap-0.5"
          >
            <IconTooltip label="Reduzir zoom" side="bottom">
              <button
                type="button"
                onClick={() => handleZoomBy(1 / ZOOM_STEP)}
                aria-label="Reduzir zoom"
                title="Reduzir zoom"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <MinusIcon className="h-3 w-3" />
              </button>
            </IconTooltip>
            <span
              data-testid="canvas-zoom-label"
              className="min-w-[40px] text-center font-mono text-[10px] tabular-nums text-zinc-300"
            >
              {Math.round(floor.camera.zoom * 100)}%
            </span>
            <IconTooltip label="Aumentar zoom" side="bottom">
              <button
                type="button"
                onClick={() => handleZoomBy(ZOOM_STEP)}
                aria-label="Aumentar zoom"
                title="Aumentar zoom"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <PlusIcon className="h-3 w-3" />
              </button>
            </IconTooltip>
            <IconTooltip label="Resetar câmera (100%)" side="bottom">
              <button
                type="button"
                onClick={() => onCameraChange({ x: 0, y: 0, zoom: 1 })}
                aria-label="Reset"
                title="Resetar câmera (100%)"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <ResetViewIcon className="h-3 w-3" />
              </button>
            </IconTooltip>
            <IconTooltip label="Ajustar à tela (Fit)" side="bottom">
              <button
                type="button"
                onClick={handleFit}
                aria-label="Fit"
                title="Ajustar à tela (Fit)"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <FitIcon className="h-3.5 w-3.5" />
              </button>
            </IconTooltip>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="pointer-events-auto absolute top-14 left-1/2 z-30 flex max-w-md -translate-x-1/2 items-start justify-between gap-3 rounded-lg border border-white/15 bg-zinc-900/95 px-3 py-2 text-xs text-rose-200 shadow-lg"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dispensar erro"
              className="shrink-0 text-zinc-400 hover:text-zinc-100"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Quiet bottom-left cwd & node count whisper */}
        <div
          className="pointer-events-auto absolute bottom-3 left-3 z-20 flex max-w-[220px] items-center gap-2 font-mono text-[10px] text-zinc-500"
          title={`${activeCwd} · ${floor.nodes.length} nós · ${floor.edges.length} cabos`}
        >
          <span
            data-testid="active-floor-cwd"
            title={activeCwd}
            className="select-all truncate"
          >
            {activeCwd}
          </span>
          <span className="shrink-0 text-zinc-700" aria-hidden="true">
            ·
          </span>
          <span data-testid="canvas-node-count" className="shrink-0 tabular-nums">
            {floor.nodes.length}
          </span>
        </div>

        {/* Bottom-right interactive minimap */}
        <div className="pointer-events-auto absolute right-3 bottom-3 z-20">
          <CanvasMinimap
            nodes={floor.nodes}
            visibleBounds={visibleBounds}
            onCenterWorld={(worldPoint) =>
              onCameraChange(
                centerCameraOnWorldPoint(worldPoint, floor.camera.zoom, viewport),
              )
            }
          />
        </div>

        {floatingLayer}

        {/* Lifted focus overlay */}
        {liftedNode && (
          <div
            data-testid="canvas-lift-overlay"
            onClick={() => onSetLiftedNode(null)}
            className="absolute inset-0 z-40 flex items-center justify-center bg-black/70 p-8 backdrop-blur-xs"
          >
            <div
              onClick={(event) => event.stopPropagation()}
              className="h-full max-h-[820px] w-full max-w-5xl"
            >
              <CanvasNodeCard
                node={liftedNode}
                zoom={1}
                isVisible
                mode="lifted"
                renderContent={renderNodeContent}
                onMove={onMoveNode}
                onResize={onResizeNode}
                onRename={onRenameNode}
                onToggleLift={onToggleLiftNode}
                onToggleDock={handleToggleDock}
                onRemove={onRemoveNode}
              />
            </div>
          </div>
        )}
      </div>

      {/* Full-height docked side column */}
      {dockedNode && (
        <aside
          data-testid="canvas-docked-column"
          className="h-full w-[380px] max-w-[45vw] shrink-0 border-l border-zinc-800 bg-zinc-950 p-2"
        >
          <CanvasNodeCard
            node={dockedNode}
            zoom={1}
            isVisible
            mode="docked"
            renderContent={renderNodeContent}
            onMove={onMoveNode}
            onResize={onResizeNode}
            onRename={onRenameNode}
            onToggleLift={onToggleLiftNode}
            onToggleDock={handleToggleDock}
            onRemove={onRemoveNode}
          />
        </aside>
      )}

      {createTerminalProviderId !== null && (
        <CreateTerminalModal
          initialProviderId={createTerminalProviderId}
          floorRoot={activeCwd}
          providers={providers}
          providersLoading={providersLoading}
          existingNodeCount={floor.nodes.length}
          roles={roles}
          onCancel={() => setCreateTerminalProviderId(null)}
          onSubmit={(descriptor, title, roleId) => {
            onAddNode(
              createPlaceholderNode(
                descriptor.nodeKind,
                floor.camera,
                viewport,
                floor.nodes.length,
                descriptor,
                title,
                roleId ?? null,
              ),
            );
            setCreateTerminalProviderId(null);
          }}
        />
      )}
    </div>
  );
}
