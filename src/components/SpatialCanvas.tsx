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
import type { EdgeTraffic } from '../lib/cableGraph';
import { resolveFloorCwd } from '../lib/floorHelpers';
import type { ProviderInfo } from '../lib/providersClient';
import type { CameraState, CanvasNode, Floor } from '../types/workspace';
import { AgyStatusBadge } from './AgyStatusBadge';
import { CableLayer, type CableDraft } from './CableLayer';
import { CanvasMinimap } from './CanvasMinimap';
import {
  CanvasNodeCard,
  type NodeContentRenderer,
} from './CanvasNodeCard';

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
  onRefreshProviders?: () => void;
  renderNodeContent?: NodeContentRenderer;
  overlayLayer?: ReactNode;
  floatingLayer?: ReactNode;
  onDismissError: () => void;
  onCameraChange: (camera: CameraState) => void;
  onAddNode: (node: CanvasNode) => void;
  onCreateNote?: (suggestedNode: CanvasNode) => void;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onResizeNode: (nodeId: string, width: number, height: number) => void;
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
  providerKind?: 'agy' | 'shell',
): CanvasNode {
  const center = screenToWorld(
    { x: viewport.width / 2, y: viewport.height / 2 },
    camera,
  );
  const offset = (existingCount % 5) * 28;
  const width = kind === 'note' ? 300 : 540;
  const height = kind === 'note' ? 220 : 340;
  const id = `node-${providerKind ?? kind}-${Date.now()}-${existingCount}`;
  const title =
    kind === 'note'
      ? `Nota ${existingCount + 1}`
      : providerKind === 'agy'
        ? `agy ${existingCount + 1}`
        : `Shell ${existingCount + 1}`;
  const provider =
    kind === 'note'
      ? null
      : providerKind === 'agy'
        ? {
            kind: 'agy' as const,
            label: 'Antigravity CLI',
            command: null,
            args: [],
            env: {},
          }
        : {
            kind: 'shell' as const,
            label: 'Shell nativo',
            command: null,
            args: [],
            env: {},
          };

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
    metadata: {},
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
  onRefreshProviders,
  renderNodeContent,
  overlayLayer,
  floatingLayer,
  onDismissError,
  onCameraChange,
  onAddNode,
  onCreateNote,
  onMoveNode,
  onResizeNode,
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
        if (document.querySelector('[data-composer-overlay-open="true"]')) {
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

        {/* Top-left compact Floor & quick-add HUD */}
        <div className="pointer-events-auto absolute top-3 left-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2 rounded-lg border border-zinc-800/90 bg-zinc-900/90 px-3 py-1.5 text-[11px] shadow-lg backdrop-blur-xs">
          <span
            data-testid="active-floor-cwd"
            title={activeCwd}
            className="max-w-[280px] select-all truncate font-mono text-zinc-300"
          >
            {activeCwd}
          </span>
          <span className="text-zinc-600">|</span>
          <span className="font-mono text-zinc-400">
            nós: {floor.nodes.length}
          </span>
          <span className="font-mono text-zinc-500">
            cabos: {floor.edges.length}
          </span>
          <span className="text-zinc-600">|</span>
          <AgyStatusBadge
            providers={providers}
            loading={providersLoading}
            onRefresh={onRefreshProviders}
          />
          <button
            type="button"
            onClick={() =>
              onAddNode(
                createPlaceholderNode(
                  'agent',
                  floor.camera,
                  viewport,
                  floor.nodes.length,
                  'agy',
                ),
              )
            }
            className="rounded border border-zinc-700 bg-zinc-950/70 px-2 py-0.5 text-[11px] text-zinc-200 transition hover:border-emerald-500/60 hover:text-emerald-300 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
          >
            + agy
          </button>
          <button
            type="button"
            onClick={() =>
              onAddNode(
                createPlaceholderNode(
                  'terminal',
                  floor.camera,
                  viewport,
                  floor.nodes.length,
                  'shell',
                ),
              )
            }
            className="rounded border border-zinc-700 bg-zinc-950/70 px-2 py-0.5 text-[11px] text-zinc-200 transition hover:border-sky-500/60 hover:text-sky-300 focus:outline-none focus:ring-1 focus:ring-sky-500/50"
          >
            + Shell
          </button>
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
            className="rounded border border-zinc-700 bg-zinc-950/70 px-2 py-0.5 text-[11px] text-zinc-200 transition hover:border-amber-500/60 hover:text-amber-300 focus:outline-none focus:ring-1 focus:ring-amber-500/50"
          >
            + Nota
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="pointer-events-auto absolute top-14 left-3 z-30 flex max-w-md items-start justify-between gap-3 rounded-lg border border-rose-500/40 bg-zinc-900/95 px-3 py-2 text-xs text-rose-200 shadow-lg"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dispensar erro"
              className="shrink-0 text-rose-300 hover:text-rose-100"
            >
              ×
            </button>
          </div>
        )}

        {/* Bottom-left zoom toolbar */}
        <div
          aria-label="Controles de zoom"
          className="pointer-events-auto absolute bottom-3 left-3 z-20 flex items-center gap-1 rounded-lg border border-zinc-800/90 bg-zinc-900/90 p-1 text-xs shadow-lg backdrop-blur-xs"
        >
          <button
            type="button"
            onClick={() => handleZoomBy(1 / ZOOM_STEP)}
            aria-label="Reduzir zoom"
            className="rounded px-2 py-1 text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            −
          </button>
          <span
            data-testid="canvas-zoom-label"
            className="min-w-[46px] text-center font-mono text-[11px] text-zinc-200"
          >
            {Math.round(floor.camera.zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => handleZoomBy(ZOOM_STEP)}
            aria-label="Aumentar zoom"
            className="rounded px-2 py-1 text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => onCameraChange({ x: 0, y: 0, zoom: 1 })}
            className="rounded px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={handleFit}
            className="rounded px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            Fit
          </button>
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
            onToggleLift={onToggleLiftNode}
            onToggleDock={handleToggleDock}
            onRemove={onRemoveNode}
          />
        </aside>
      )}
    </div>
  );
}
