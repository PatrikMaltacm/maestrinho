import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CableLayer } from './CableLayer';
import type { CableEdge, CanvasNode } from '../types/workspace';

const nodes: CanvasNode[] = [
  {
    id: 'qa',
    title: 'QA',
    kind: 'agent',
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    provider: null,
    contentRef: null,
    metadata: {},
  },
  {
    id: 'dev',
    title: 'Dev',
    kind: 'agent',
    x: 420,
    y: 0,
    width: 200,
    height: 120,
    provider: null,
    contentRef: null,
    metadata: {},
  },
];

const edge: CableEdge = {
  id: 'e1',
  sourceNodeId: 'qa',
  targetNodeId: 'dev',
  kind: 'control',
  label: null,
  enabled: true,
  bidirectional: false,
  manualGate: true,
};

describe('CableLayer', () => {
  it('renderiza badge GATE + fila, preview de drag e popover de configuracao/remocao', () => {
    const onSelectEdge = vi.fn();
    const onToggleDirection = vi.fn();
    const onToggleManualGate = vi.fn();
    const onRemoveEdge = vi.fn();

    render(
      <CableLayer
        nodes={nodes}
        edges={[edge]}
        selectedEdgeId="e1"
        edgeTraffic={{ e1: { queued: 3, pulsing: true } }}
        draft={{
          sourceNodeId: 'qa',
          side: 'right',
          currentWorld: { x: 320, y: 120 },
        }}
        onSelectEdge={onSelectEdge}
        onToggleDirection={onToggleDirection}
        onToggleManualGate={onToggleManualGate}
        onRemoveEdge={onRemoveEdge}
      />,
    );

    expect(screen.getByTestId('cable-layer')).toHaveClass('pointer-events-none');
    expect(screen.getByTestId('cable-draft-path')).toBeInTheDocument();
    expect(screen.getByTestId('cable-badge-e1')).toHaveTextContent('GATE');
    expect(screen.getByTestId('cable-badge-e1')).toHaveTextContent('3');

    fireEvent.click(screen.getByTestId('cable-hit-e1'));
    expect(onSelectEdge).toHaveBeenCalledWith('e1');

    fireEvent.click(screen.getByRole('button', { name: 'Direcional' }));
    expect(onToggleDirection).toHaveBeenCalledWith('e1');

    fireEvent.click(screen.getByRole('button', { name: 'Gate manual' }));
    expect(onToggleManualGate).toHaveBeenCalledWith('e1');

    fireEvent.click(screen.getByRole('button', { name: 'Remover cabo' }));
    expect(onRemoveEdge).toHaveBeenCalledWith('e1');
  });
});
