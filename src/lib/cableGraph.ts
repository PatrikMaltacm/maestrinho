import type { CableEdge, CanvasNode } from '../types/workspace';
import type { Point } from './canvasMath';

export interface EdgeTraffic {
  queued: number;
  pulsing?: boolean;
}

export type CableValidationResult =
  | { valid: true }
  | { valid: false; reason: string };

export function validateCableConnection(
  nodes: readonly CanvasNode[],
  edges: readonly CableEdge[],
  sourceNodeId: string,
  targetNodeId: string,
): CableValidationResult {
  if (!sourceNodeId || !targetNodeId) {
    return { valid: false, reason: 'Origem ou destino inválido.' };
  }
  if (sourceNodeId === targetNodeId) {
    return { valid: false, reason: 'Não é permitido conectar um nó a si mesmo.' };
  }
  if (!nodes.some((node) => node.id === sourceNodeId)) {
    return { valid: false, reason: 'Nó de origem não encontrado.' };
  }
  if (!nodes.some((node) => node.id === targetNodeId)) {
    return { valid: false, reason: 'Nó de destino não encontrado.' };
  }

  const duplicate = edges.some(
    (edge) =>
      (edge.sourceNodeId === sourceNodeId &&
        edge.targetNodeId === targetNodeId) ||
      (edge.bidirectional &&
        edge.sourceNodeId === targetNodeId &&
        edge.targetNodeId === sourceNodeId),
  );
  if (duplicate) {
    return {
      valid: false,
      reason: 'Já existe um cabo autorizando essa conexão.',
    };
  }

  return { valid: true };
}

export function buildCableEdgeId(
  sourceNodeId: string,
  targetNodeId: string,
  existingIds: readonly string[],
): string {
  const base = `edge-${sourceNodeId}-to-${targetNodeId}`;
  const used = new Set(existingIds);
  if (!used.has(base)) {
    return base;
  }
  let idx = 2;
  while (used.has(`${base}-${idx}`)) {
    idx += 1;
  }
  return `${base}-${idx}`;
}

export function getPortPosition(
  node: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>,
  side: 'left' | 'right',
): Point {
  return {
    x: side === 'left' ? node.x : node.x + node.width,
    y: node.y + node.height / 2,
  };
}

export function getNodeAnchors(
  source: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>,
  target: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>,
): { start: Point; end: Point; direction: 'ltr' | 'rtl' } {
  const sourceCenterX = source.x + source.width / 2;
  const targetCenterX = target.x + target.width / 2;
  if (targetCenterX < sourceCenterX) {
    return {
      start: getPortPosition(source, 'left'),
      end: getPortPosition(target, 'right'),
      direction: 'rtl',
    };
  }
  return {
    start: getPortPosition(source, 'right'),
    end: getPortPosition(target, 'left'),
    direction: 'ltr',
  };
}

export function computeBezierControlPoints(
  start: Point,
  end: Point,
): { cp1: Point; cp2: Point } {
  const pull = Math.max(48, Math.abs(end.x - start.x) * 0.45);
  const sign = end.x >= start.x ? 1 : -1;
  return {
    cp1: { x: start.x + pull * sign, y: start.y },
    cp2: { x: end.x - pull * sign, y: end.y },
  };
}

export function computeBezierPath(start: Point, end: Point): string {
  const { cp1, cp2 } = computeBezierControlPoints(start, end);
  return `M ${start.x} ${start.y} C ${cp1.x} ${cp1.y} ${cp2.x} ${cp2.y} ${end.x} ${end.y}`;
}

export function computeBezierMidpoint(start: Point, end: Point): Point {
  const { cp1, cp2 } = computeBezierControlPoints(start, end);
  // Cubic Bezier evaluated at t = 0.5: (p0 + 3*cp1 + 3*cp2 + p3) / 8.
  return {
    x: (start.x + 3 * cp1.x + 3 * cp2.x + end.x) / 8,
    y: (start.y + 3 * cp1.y + 3 * cp2.y + end.y) / 8,
  };
}

/**
 * Returns unique peer node IDs that `nodeId` is authorized to message according to active cables.
 * Ready for the A2A Message Broker ACL check in #19.
 */
export function getAuthorizedPeers(
  edges: readonly CableEdge[],
  nodeId: string,
): string[] {
  const peers = new Set<string>();
  for (const edge of edges) {
    if (!edge.enabled) {
      continue;
    }
    if (edge.sourceNodeId === nodeId) {
      peers.add(edge.targetNodeId);
    } else if (edge.bidirectional && edge.targetNodeId === nodeId) {
      peers.add(edge.sourceNodeId);
    }
  }
  return [...peers];
}
