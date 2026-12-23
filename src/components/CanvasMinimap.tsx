import { useRef, type PointerEvent } from 'react';
import {
  computeMinimapProjection,
  minimapPointToWorld,
  worldRectToMinimap,
  type Point,
  type Rect,
} from '../lib/canvasMath';
import type { CanvasNode } from '../types/workspace';

const MINIMAP_WIDTH = 180;
const MINIMAP_HEIGHT = 120;

interface CanvasMinimapProps {
  nodes: readonly CanvasNode[];
  visibleBounds: Rect;
  onCenterWorld: (worldPoint: Point) => void;
}

export function CanvasMinimap({
  nodes,
  visibleBounds,
  onCenterWorld,
}: CanvasMinimapProps) {
  const dragging = useRef(false);
  const projection = computeMinimapProjection(nodes, visibleBounds, {
    width: MINIMAP_WIDTH,
    height: MINIMAP_HEIGHT,
  });
  const viewportRect = worldRectToMinimap(visibleBounds, projection);

  const centerFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const worldPoint = minimapPointToWorld(
      {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      },
      projection,
    );
    onCenterWorld(worldPoint);
  };

  return (
    <div
      data-testid="canvas-minimap"
      aria-label="Minimapa do canvas"
      style={{ width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
      onPointerDown={(event) => {
        event.stopPropagation();
        dragging.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        centerFromPointer(event);
      }}
      onPointerMove={(event) => {
        if (!dragging.current) {
          return;
        }
        centerFromPointer(event);
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
      className="relative cursor-crosshair overflow-hidden rounded-lg border border-zinc-700/80 bg-zinc-950/90 shadow-lg backdrop-blur-xs"
    >
      {nodes.map((node) => {
        const rect = worldRectToMinimap(node, projection);
        const color =
          node.kind === 'agent'
            ? 'bg-emerald-400/70'
            : node.kind === 'note'
              ? 'bg-amber-400/70'
              : 'bg-sky-400/70';
        return (
          <div
            key={node.id}
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
            className={`pointer-events-none absolute rounded-[1px] ${color}`}
          />
        );
      })}
      <div
        style={{
          left: viewportRect.x,
          top: viewportRect.y,
          width: viewportRect.width,
          height: viewportRect.height,
        }}
        className="pointer-events-none absolute rounded-[2px] border border-emerald-400/90 bg-emerald-400/10"
      />
    </div>
  );
}
