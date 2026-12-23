import {
  computeBezierMidpoint,
  computeBezierPath,
  getNodeAnchors,
  getPortPosition,
  type EdgeTraffic,
} from '../lib/cableGraph';
import type { Point } from '../lib/canvasMath';
import type { CableEdge, CanvasNode } from '../types/workspace';

export interface CableDraft {
  sourceNodeId: string;
  side: 'left' | 'right';
  currentWorld: Point;
}

interface CableLayerProps {
  nodes: readonly CanvasNode[];
  edges: readonly CableEdge[];
  selectedEdgeId: string | null;
  edgeTraffic: Readonly<Record<string, EdgeTraffic>>;
  draft: CableDraft | null;
  onSelectEdge: (edgeId: string) => void;
  onToggleDirection: (edgeId: string) => void;
  onToggleManualGate: (edgeId: string) => void;
  onRemoveEdge: (edgeId: string) => void;
}

export function CableLayer({
  nodes,
  edges,
  selectedEdgeId,
  edgeTraffic,
  draft,
  onSelectEdge,
  onToggleDirection,
  onToggleManualGate,
  onRemoveEdge,
}: CableLayerProps) {
  const nodeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  const draftSource = draft ? nodeById.get(draft.sourceNodeId) : undefined;
  const draftPath =
    draft && draftSource
      ? computeBezierPath(
          getPortPosition(draftSource, draft.side),
          draft.currentWorld,
        )
      : null;

  return (
    <div
      data-testid="cable-layer"
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
    >
      <svg
        width="1"
        height="1"
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
      >
        <defs>
          <marker
            id="cable-arrow-sky"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
          <marker
            id="cable-arrow-emerald"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
          </marker>
          <marker
            id="cable-arrow-amber"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
          </marker>
        </defs>

        {edges.map((edge) => {
          const source = nodeById.get(edge.sourceNodeId);
          const target = nodeById.get(edge.targetNodeId);
          if (!source || !target) {
            return null;
          }

          const { start, end } = getNodeAnchors(source, target);
          const pathD = computeBezierPath(start, end);
          const isSelected = selectedEdgeId === edge.id;
          const traffic = edgeTraffic[edge.id];
          const isPulsing = Boolean(traffic?.pulsing);
          const stroke = isSelected || isPulsing
            ? '#34d399'
            : edge.manualGate
              ? '#fbbf24'
              : '#38bdf8';
          const markerKey =
            isSelected || isPulsing
              ? 'emerald'
              : edge.manualGate
                ? 'amber'
                : 'sky';

          return (
            <g key={edge.id}>
              <path
                d={pathD}
                fill="none"
                stroke={stroke}
                strokeWidth={isSelected ? 3 : 2}
                strokeDasharray={
                  edge.manualGate && !isPulsing ? '6 4' : undefined
                }
                strokeOpacity={edge.enabled ? 0.9 : 0.35}
                markerEnd={`url(#cable-arrow-${markerKey})`}
                markerStart={
                  edge.bidirectional
                    ? `url(#cable-arrow-${markerKey})`
                    : undefined
                }
                className={isPulsing ? 'cable-flow-active' : undefined}
              />
              <path
                data-testid={`cable-hit-${edge.id}`}
                d={pathD}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                className="pointer-events-auto cursor-pointer"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectEdge(edge.id);
                }}
              />
            </g>
          );
        })}

        {draftPath && (
          <path
            data-testid="cable-draft-path"
            d={draftPath}
            fill="none"
            stroke="#34d399"
            strokeWidth={2}
            strokeDasharray="6 4"
          />
        )}
      </svg>

      {edges.map((edge) => {
        const source = nodeById.get(edge.sourceNodeId);
        const target = nodeById.get(edge.targetNodeId);
        if (!source || !target) {
          return null;
        }

        const { start, end } = getNodeAnchors(source, target);
        const mid = computeBezierMidpoint(start, end);
        const traffic = edgeTraffic[edge.id];
        const queued = traffic?.queued ?? 0;
        const isSelected = selectedEdgeId === edge.id;
        const showBadge = edge.manualGate || queued > 0;

        if (!showBadge && !isSelected) {
          return null;
        }

        return (
          <div
            key={`overlay-${edge.id}`}
            style={{
              transform: `translate3d(${mid.x}px, ${mid.y}px, 0) translate(-50%, -50%)`,
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="pointer-events-auto absolute top-0 left-0 z-30 flex flex-col items-center gap-1"
          >
            {showBadge && (
              <button
                type="button"
                data-testid={`cable-badge-${edge.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectEdge(edge.id);
                }}
                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[10px] shadow ${
                  edge.manualGate
                    ? 'border-amber-500/60 bg-zinc-950/95 text-amber-300'
                    : 'border-sky-500/60 bg-zinc-950/95 text-sky-300'
                }`}
              >
                {edge.manualGate && <span title="Gate manual ativo">GATE</span>}
                {queued > 0 && <span>{queued}</span>}
              </button>
            )}

            {isSelected && (
              <div
                data-testid={`cable-popover-${edge.id}`}
                className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900/95 p-1 text-[10px] shadow-xl backdrop-blur-xs"
              >
                <button
                  type="button"
                  onClick={() => onToggleDirection(edge.id)}
                  className="whitespace-nowrap rounded border border-zinc-700 bg-zinc-950/80 px-2 py-0.5 text-zinc-200 transition hover:border-emerald-500/60"
                >
                  {edge.bidirectional ? 'Bidirecional' : 'Direcional'}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleManualGate(edge.id)}
                  className={`whitespace-nowrap rounded border px-2 py-0.5 transition ${
                    edge.manualGate
                      ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                      : 'border-zinc-700 bg-zinc-950/80 text-zinc-300 hover:border-amber-500/50'
                  }`}
                >
                  Gate manual
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveEdge(edge.id)}
                  className="whitespace-nowrap rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-rose-200 transition hover:bg-rose-500/25"
                >
                  Remover cabo
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
