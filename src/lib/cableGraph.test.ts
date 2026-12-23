import { describe, expect, it } from 'vitest';
import {
  buildCableEdgeId,
  computeBezierMidpoint,
  computeBezierPath,
  getAuthorizedPeers,
  getNodeAnchors,
  validateCableConnection,
} from './cableGraph';
import type { CableEdge, CanvasNode } from '../types/workspace';

function node(id: string, x: number, y: number): CanvasNode {
  return {
    id,
    title: id,
    kind: 'agent',
    x,
    y,
    width: 200,
    height: 100,
    provider: null,
    contentRef: null,
    metadata: {},
  };
}

describe('cableGraph', () => {
  it('rejeita self-loop, no inexistente e duplicata direcional/bidirecional', () => {
    const nodes = [node('qa', 0, 0), node('sm', 400, 0), node('dev', 800, 0)];
    const existing: CableEdge[] = [
      {
        id: 'e1',
        sourceNodeId: 'qa',
        targetNodeId: 'sm',
        kind: 'control',
        label: null,
        enabled: true,
        bidirectional: false,
        manualGate: false,
      },
      {
        id: 'e2',
        sourceNodeId: 'sm',
        targetNodeId: 'dev',
        kind: 'control',
        label: null,
        enabled: true,
        bidirectional: true,
        manualGate: false,
      },
    ];

    expect(validateCableConnection(nodes, existing, 'qa', 'qa').valid).toBe(
      false,
    );
    expect(validateCableConnection(nodes, existing, 'qa', 'ghost').valid).toBe(
      false,
    );
    expect(validateCableConnection(nodes, existing, 'qa', 'sm').valid).toBe(
      false,
    );
    // Reverse of directional edge is allowed (e.g. QA -> SM and SM -> QA separately).
    expect(validateCableConnection(nodes, existing, 'sm', 'qa').valid).toBe(
      true,
    );
    // Reverse of bidirectional edge is duplicate.
    expect(validateCableConnection(nodes, existing, 'dev', 'sm').valid).toBe(
      false,
    );
    expect(buildCableEdgeId('qa', 'sm', ['edge-qa-to-sm'])).toBe(
      'edge-qa-to-sm-2',
    );
  });

  it('calcula ancoras, curva Bezier e ponto medio', () => {
    const a = node('a', 0, 0);
    const b = node('b', 400, 200);
    const anchors = getNodeAnchors(a, b);
    expect(anchors.direction).toBe('ltr');
    expect(anchors.start).toEqual({ x: 200, y: 50 });
    expect(anchors.end).toEqual({ x: 400, y: 250 });

    const path = computeBezierPath(anchors.start, anchors.end);
    expect(path).toMatch(/^M 200 50 C .+ 400 250$/);

    const mid = computeBezierMidpoint(anchors.start, anchors.end);
    expect(mid.x).toBeCloseTo(300, 5);
    expect(mid.y).toBeCloseTo(150, 5);

    const reversed = getNodeAnchors(b, a);
    expect(reversed.direction).toBe('rtl');
  });

  it('computa peers autorizados (ACL) respeitando enabled e bidirectional', () => {
    const edges: CableEdge[] = [
      {
        id: 'e1',
        sourceNodeId: 'qa',
        targetNodeId: 'sm',
        kind: 'control',
        label: null,
        enabled: true,
        bidirectional: false,
        manualGate: false,
      },
      {
        id: 'e2',
        sourceNodeId: 'sm',
        targetNodeId: 'dev',
        kind: 'control',
        label: null,
        enabled: true,
        bidirectional: true,
        manualGate: false,
      },
      {
        id: 'e3',
        sourceNodeId: 'qa',
        targetNodeId: 'dev',
        kind: 'control',
        label: null,
        enabled: false,
        bidirectional: false,
        manualGate: false,
      },
    ];

    expect(getAuthorizedPeers(edges, 'qa')).toEqual(['sm']);
    expect(getAuthorizedPeers(edges, 'sm')).toEqual(['dev']);
    expect(getAuthorizedPeers(edges, 'dev')).toEqual(['sm']);
  });
});
