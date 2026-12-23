import type { CameraState, CanvasNode } from '../types/workspace';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;
export const ZOOM_STEP = 1.2;
export const MIN_NODE_WIDTH = 180;
export const MIN_NODE_HEIGHT = 120;
export const DEFAULT_CULL_MARGIN = 160;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface MinimapProjection {
  scale: number;
  offsetX: number;
  offsetY: number;
  bounds: Rect;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    return 1;
  }
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

export function screenToWorld(point: Point, camera: CameraState): Point {
  const zoom = clampZoom(camera.zoom);
  return {
    x: (point.x - camera.x) / zoom,
    y: (point.y - camera.y) / zoom,
  };
}

export function worldToScreen(point: Point, camera: CameraState): Point {
  const zoom = clampZoom(camera.zoom);
  return {
    x: point.x * zoom + camera.x,
    y: point.y * zoom + camera.y,
  };
}

/**
 * Zooms while keeping the world point currently under `screenPoint` stationary on screen.
 */
export function zoomAtPoint(
  camera: CameraState,
  screenPoint: Point,
  nextZoom: number,
): CameraState {
  const zoom = clampZoom(nextZoom);
  const anchor = screenToWorld(screenPoint, camera);
  return {
    x: screenPoint.x - anchor.x * zoom,
    y: screenPoint.y - anchor.y * zoom,
    zoom,
  };
}

export function getVisibleWorldBounds(
  camera: CameraState,
  viewport: ViewportSize,
): Rect {
  const width = Math.max(0, viewport.width);
  const height = Math.max(0, viewport.height);
  const topLeft = screenToWorld({ x: 0, y: 0 }, camera);
  const bottomRight = screenToWorld({ x: width, y: height }, camera);

  return {
    x: topLeft.x,
    y: topLeft.y,
    width: bottomRight.x - topLeft.x,
    height: bottomRight.y - topLeft.y,
  };
}

export function isNodeVisible(
  node: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>,
  visibleBounds: Rect,
  margin: number = DEFAULT_CULL_MARGIN,
): boolean {
  const safeMargin = Math.max(0, margin);
  const minX = visibleBounds.x - safeMargin;
  const minY = visibleBounds.y - safeMargin;
  const maxX = visibleBounds.x + visibleBounds.width + safeMargin;
  const maxY = visibleBounds.y + visibleBounds.height + safeMargin;

  return (
    node.x + node.width >= minX &&
    node.x <= maxX &&
    node.y + node.height >= minY &&
    node.y <= maxY
  );
}

export function clampNodeSize(
  width: number,
  height: number,
): { width: number; height: number } {
  return {
    width: Math.max(MIN_NODE_WIDTH, Number.isFinite(width) ? width : MIN_NODE_WIDTH),
    height: Math.max(
      MIN_NODE_HEIGHT,
      Number.isFinite(height) ? height : MIN_NODE_HEIGHT,
    ),
  };
}

export function computeNodesBounds(
  nodes: readonly Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>[],
): Rect | null {
  const first = nodes[0];
  if (!first) {
    return null;
  }

  let minX = first.x;
  let minY = first.y;
  let maxX = first.x + first.width;
  let maxY = first.y + first.height;

  for (let i = 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) {
      continue;
    }
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function fitBoundsToViewport(
  bounds: Rect,
  viewport: ViewportSize,
  padding = 64,
): CameraState {
  const innerWidth = Math.max(1, viewport.width - padding * 2);
  const innerHeight = Math.max(1, viewport.height - padding * 2);
  const boundsWidth = Math.max(1, bounds.width);
  const boundsHeight = Math.max(1, bounds.height);

  const zoom = clampZoom(
    Math.min(innerWidth / boundsWidth, innerHeight / boundsHeight, 1),
  );
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;

  return {
    x: viewport.width / 2 - centerX * zoom,
    y: viewport.height / 2 - centerY * zoom,
    zoom,
  };
}

export function centerCameraOnWorldPoint(
  worldPoint: Point,
  zoom: number,
  viewport: ViewportSize,
): CameraState {
  const safeZoom = clampZoom(zoom);
  return {
    x: viewport.width / 2 - worldPoint.x * safeZoom,
    y: viewport.height / 2 - worldPoint.y * safeZoom,
    zoom: safeZoom,
  };
}

export function computeMinimapProjection(
  nodes: readonly Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>[],
  visibleBounds: Rect,
  minimapSize: ViewportSize,
  padding = 10,
): MinimapProjection {
  const nodesBounds = computeNodesBounds(nodes);
  const minX = nodesBounds
    ? Math.min(nodesBounds.x, visibleBounds.x)
    : visibleBounds.x;
  const minY = nodesBounds
    ? Math.min(nodesBounds.y, visibleBounds.y)
    : visibleBounds.y;
  const maxX = nodesBounds
    ? Math.max(
        nodesBounds.x + nodesBounds.width,
        visibleBounds.x + visibleBounds.width,
      )
    : visibleBounds.x + visibleBounds.width;
  const maxY = nodesBounds
    ? Math.max(
        nodesBounds.y + nodesBounds.height,
        visibleBounds.y + visibleBounds.height,
      )
    : visibleBounds.y + visibleBounds.height;

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const availableW = Math.max(1, minimapSize.width - padding * 2);
  const availableH = Math.max(1, minimapSize.height - padding * 2);

  const scale = Math.min(availableW / spanX, availableH / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;

  return {
    scale,
    offsetX: (minimapSize.width - drawnW) / 2 - minX * scale,
    offsetY: (minimapSize.height - drawnH) / 2 - minY * scale,
    bounds: { x: minX, y: minY, width: spanX, height: spanY },
  };
}

export function worldRectToMinimap(
  rect: Rect,
  projection: MinimapProjection,
): Rect {
  return {
    x: rect.x * projection.scale + projection.offsetX,
    y: rect.y * projection.scale + projection.offsetY,
    width: Math.max(2, rect.width * projection.scale),
    height: Math.max(2, rect.height * projection.scale),
  };
}

export function minimapPointToWorld(
  point: Point,
  projection: MinimapProjection,
): Point {
  const safeScale = projection.scale > 0 ? projection.scale : 1;
  return {
    x: (point.x - projection.offsetX) / safeScale,
    y: (point.y - projection.offsetY) / safeScale,
  };
}
