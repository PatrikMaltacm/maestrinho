import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BandLayer } from './BandLayer';
import type { Band, CanvasNode } from '../types/workspace';

const originalPointerEvent = globalThis.PointerEvent;

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  if (typeof globalThis.PointerEvent === 'undefined') {
    globalThis.PointerEvent = TestPointerEvent as unknown as typeof PointerEvent;
  }
});

afterAll(() => {
  if (originalPointerEvent === undefined) {
    delete (globalThis as { PointerEvent?: typeof PointerEvent }).PointerEvent;
  } else {
    globalThis.PointerEvent = originalPointerEvent;
  }
});

const nodes: CanvasNode[] = [
  {
    id: 'n-agent-1',
    title: 'Dev Agent',
    kind: 'agent',
    x: 100,
    y: 120,
    width: 300,
    height: 200,
    provider: null,
    contentRef: null,
    metadata: {},
  },
  {
    id: 'n-agent-2',
    title: 'QA Agent',
    kind: 'agent',
    x: 420,
    y: 120,
    width: 300,
    height: 200,
    provider: null,
    contentRef: null,
    metadata: {},
  },
  {
    id: 'n-note-1',
    title: 'Plano',
    kind: 'note',
    x: 100,
    y: 360,
    width: 240,
    height: 160,
    provider: null,
    contentRef: null,
    metadata: {},
  },
];

const baseBands: Band[] = [
  {
    id: 'band-1',
    title: 'Squad Core',
    color: 'emerald',
    x: 60,
    y: 60,
    width: 720,
    height: 500,
    collapsed: false,
    nodeIds: ['n-agent-1', 'n-note-1'],
  },
  {
    id: 'band-2',
    title: 'Squad QA',
    color: 'sky',
    x: 900,
    y: 60,
    width: 400,
    height: 360,
    collapsed: false,
    nodeIds: ['n-agent-2'],
  },
];

function renderLayer(
  overrides?: Partial<React.ComponentProps<typeof BandLayer>>,
) {
  const props: React.ComponentProps<typeof BandLayer> = {
    bands: baseBands,
    nodes,
    zoom: 1,
    onMoveBand: vi.fn(),
    onResizeBand: vi.fn(),
    onRenameBand: vi.fn(() => ({ ok: true })),
    onSetBandColor: vi.fn(() => ({ ok: true })),
    onToggleCollapse: vi.fn(),
    onFitBand: vi.fn(),
    onFocusBand: vi.fn(),
    onAssignNode: vi.fn(),
    onRemoveNode: vi.fn(),
    onRemoveBand: vi.fn(),
    ...overrides,
  };
  return { ...render(<BandLayer {...props} />), props };
}

describe('BandLayer', () => {
  it('nao renderiza container quando nao ha bands', () => {
    const { container } = renderLayer({ bands: [] });
    expect(container.firstChild).toBeNull();
  });

  it('renderiza resumo de membros e suporta arraste e redimensionamento zoom-aware', () => {
    const { props } = renderLayer({ zoom: 2 });

    expect(screen.getByTestId('band-summary-band-1')).toHaveTextContent(
      '1 agente · 1 nota',
    );

    const header = screen.getByTestId('band-header-band-1');
    fireEvent.pointerDown(header, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 160, clientY: 140 });
    fireEvent.pointerUp(header, { pointerId: 1 });

    // Delta de tela (60, 40) com zoom=2 => delta de mundo (30, 20)
    expect(props.onMoveBand).toHaveBeenLastCalledWith('band-1', 90, 80);

    const resize = screen.getByTestId('band-resize-band-1');
    fireEvent.pointerDown(resize, { pointerId: 2, button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(resize, { pointerId: 2, clientX: 300, clientY: 280 });
    fireEvent.pointerUp(resize, { pointerId: 2 });

    expect(props.onResizeBand).toHaveBeenLastCalledWith('band-1', 770, 540);
  });

  it('permite renomear inline com Enter e cancelar com Esc', () => {
    const { props } = renderLayer();

    fireEvent.click(screen.getByTestId('band-rename-btn-band-1'));
    const input = screen.getByTestId('band-rename-input-band-1');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('band-rename-error-band-1')).toBeInTheDocument();
    expect(props.onRenameBand).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('band-rename-input-band-1')).not.toBeInTheDocument();

    fireEvent.doubleClick(screen.getByTestId('band-header-band-1'));
    const input2 = screen.getByTestId('band-rename-input-band-1');
    fireEvent.change(input2, { target: { value: 'Time Frontend' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    expect(props.onRenameBand).toHaveBeenCalledWith('band-1', 'Time Frontend');
  });

  it('permite trocar cor, colapsar, ajustar, focar, gerenciar membros e excluir', () => {
    const { props } = renderLayer();

    // Cor
    fireEvent.click(screen.getByTestId('band-color-btn-band-1'));
    fireEvent.click(screen.getByTestId('band-color-option-band-1-amber'));
    expect(props.onSetBandColor).toHaveBeenCalledWith('band-1', 'amber');

    // Membros (mostra que n-agent-2 esta em Squad QA e permite mover para band-1)
    fireEvent.click(screen.getByTestId('band-members-btn-band-1'));
    const popover = screen.getByTestId('band-members-popover-band-1');
    expect(popover).toHaveTextContent('Squad QA');

    fireEvent.click(screen.getByTestId('band-member-toggle-band-1-n-agent-2'));
    expect(props.onAssignNode).toHaveBeenCalledWith('band-1', 'n-agent-2');

    fireEvent.click(screen.getByTestId('band-member-toggle-band-1-n-note-1'));
    expect(props.onRemoveNode).toHaveBeenCalledWith('band-1', 'n-note-1');

    // Collapse / Fit / Focus / Remove
    fireEvent.click(screen.getByTestId('band-collapse-btn-band-1'));
    expect(props.onToggleCollapse).toHaveBeenCalledWith('band-1');

    fireEvent.click(screen.getByTestId('band-fit-btn-band-1'));
    expect(props.onFitBand).toHaveBeenCalledWith('band-1');

    fireEvent.click(screen.getByTestId('band-focus-btn-band-1'));
    expect(props.onFocusBand).toHaveBeenCalledWith(baseBands[0]);

    fireEvent.click(screen.getByTestId('band-remove-btn-band-1'));
    expect(props.onRemoveBand).toHaveBeenCalledWith('band-1');
  });

  it('renderiza cartao compacto quando colapsado preservando contagem', () => {
    const collapsed: Band = { ...baseBands[0]!, collapsed: true };
    renderLayer({ bands: [collapsed] });

    const el = screen.getByTestId('band-band-1');
    expect(el).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('band-summary-band-1')).toHaveTextContent(
      '1 agente · 1 nota',
    );
    expect(screen.queryByTestId('band-resize-band-1')).not.toBeInTheDocument();
  });

  it('lida com band.id contendo aspas/colchetes sem erro de seletor CSS ao clicar fora ou no gatilho', () => {
    const specialId = 'band-"x"]';
    const specialBand: Band = { ...baseBands[0]!, id: specialId };
    const { rerender, props } = renderLayer({ bands: [specialBand] });

    const colorBtn = screen.getByTestId(`band-color-btn-${specialId}`);
    fireEvent.click(colorBtn);
    expect(screen.getByTestId(`band-color-popover-${specialId}`)).toBeInTheDocument();
    expect(screen.getByTestId('band-layer')).toHaveAttribute(
      'data-band-popover-open',
      'true',
    );

    // Clicar no proprio gatilho nao lanca SyntaxError e mantem popover aberto (antes do click toggle)
    expect(() => fireEvent.pointerDown(colorBtn)).not.toThrow();
    expect(screen.getByTestId(`band-color-popover-${specialId}`)).toBeInTheDocument();

    // Clicar fora fecha sem lancar DOMException
    expect(() => fireEvent.pointerDown(document.body)).not.toThrow();
    expect(
      screen.queryByTestId(`band-color-popover-${specialId}`),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('band-layer')).not.toHaveAttribute(
      'data-band-popover-open',
    );

    // Escape fecha o popover
    fireEvent.click(screen.getByTestId(`band-members-btn-${specialId}`));
    expect(screen.getByTestId(`band-members-popover-${specialId}`)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.queryByTestId(`band-members-popover-${specialId}`),
    ).not.toBeInTheDocument();

    // Remover band enquanto popover esta aberto encerra overlay limpo
    fireEvent.click(screen.getByTestId(`band-color-btn-${specialId}`));
    expect(screen.getByTestId('band-layer')).toHaveAttribute(
      'data-band-popover-open',
      'true',
    );
    rerender(<BandLayer {...props} bands={[baseBands[1]!]} />);
    expect(screen.getByTestId('band-layer')).not.toHaveAttribute(
      'data-band-popover-open',
    );
  });

  it('usa fallback de zoom=1 quando zoom e NaN ou <= 0 no arraste e resize', () => {
    const { props } = renderLayer({ zoom: Number.NaN });

    const header = screen.getByTestId('band-header-band-1');
    fireEvent.pointerDown(header, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 140, clientY: 130 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    expect(props.onMoveBand).toHaveBeenLastCalledWith('band-1', 100, 90);

    const resize = screen.getByTestId('band-resize-band-1');
    fireEvent.pointerDown(resize, { pointerId: 2, button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(resize, { pointerId: 2, clientX: 250, clientY: 260 });
    fireEvent.pointerUp(resize, { pointerId: 2 });
    expect(props.onResizeBand).toHaveBeenLastCalledWith('band-1', 770, 560);
  });
});
