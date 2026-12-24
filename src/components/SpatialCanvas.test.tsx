import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SpatialCanvas } from './SpatialCanvas';
import type { CanvasNode, Floor } from '../types/workspace';

function createFloor(nodes: CanvasNode[]): Floor {
  return {
    id: 'floor-ground',
    name: 'Ground Floor',
    kind: 'ground',
    workdir: '.',
    branch: 'main',
    camera: { x: 0, y: 0, zoom: 1 },
    nodes,
    edges: [],
  };
}

const onScreenNode: CanvasNode = {
  id: 'n-visible',
  title: 'Terminal Visível',
  kind: 'terminal',
  x: 100,
  y: 100,
  width: 360,
  height: 240,
  provider: null,
  contentRef: null,
  metadata: {},
};

const offScreenNode: CanvasNode = {
  id: 'n-hidden',
  title: 'Terminal Longe',
  kind: 'terminal',
  x: 5000,
  y: 5000,
  width: 360,
  height: 240,
  provider: null,
  contentRef: null,
  metadata: {},
};

function renderCanvas(
  overrides?: Partial<React.ComponentProps<typeof SpatialCanvas>>,
) {
  const props: React.ComponentProps<typeof SpatialCanvas> = {
    projectRoot: 'D:\\Projetos\\Repo',
    floor: createFloor([onScreenNode, offScreenNode]),
    error: null,
    liftedNodeId: null,
    dockedNodeId: null,
    onDismissError: vi.fn(),
    onCameraChange: vi.fn(),
    onAddNode: vi.fn(),
    onMoveNode: vi.fn(),
    onResizeNode: vi.fn(),
    onRemoveNode: vi.fn(),
    onSetLiftedNode: vi.fn(),
    onSetDockedNode: vi.fn(),
    onToggleLiftNode: vi.fn(),
    ...overrides,
  };
  return { ...render(<SpatialCanvas {...props} />), props };
}

describe('SpatialCanvas', () => {
  it('aplica viewport culling deixando de montar conteudo pesado em nos fora da tela', () => {
    const renderNodeContent = vi.fn((node: CanvasNode) => (
      <div data-testid={`heavy-${node.id}`}>conteudo-{node.id}</div>
    ));

    renderCanvas({ renderNodeContent });

    expect(screen.getByTestId('canvas-node-n-visible')).toHaveAttribute(
      'data-culled',
      'false',
    );
    expect(screen.getByTestId('heavy-n-visible')).toBeInTheDocument();

    expect(screen.getByTestId('canvas-node-n-hidden')).toHaveAttribute(
      'data-culled',
      'true',
    );
    expect(screen.queryByTestId('heavy-n-hidden')).not.toBeInTheDocument();
    expect(renderNodeContent).toHaveBeenCalledTimes(1);
  });

  it('aciona zoom +, -, Reset, Fit e clique no minimapa', () => {
    const { props } = renderCanvas();

    fireEvent.click(screen.getByRole('button', { name: 'Aumentar zoom' }));
    expect(props.onCameraChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ zoom: expect.closeTo(1.2, 5) }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reduzir zoom' }));
    expect(props.onCameraChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ zoom: expect.closeTo(1 / 1.2, 5) }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(props.onCameraChange).toHaveBeenLastCalledWith({
      x: 0,
      y: 0,
      zoom: 1,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Fit' }));
    expect(props.onCameraChange).toHaveBeenCalledTimes(4);

    fireEvent.pointerDown(screen.getByTestId('canvas-minimap'), {
      clientX: 90,
      clientY: 60,
      pointerId: 1,
    });
    expect(props.onCameraChange).toHaveBeenCalledTimes(5);
  });

  it('suporta modo Lift (duplo clique), docagem lateral e saida por Escape', () => {
    const { props, rerender } = renderCanvas();

    fireEvent.doubleClick(screen.getByTestId('canvas-node-header-n-visible'));
    expect(props.onToggleLiftNode).toHaveBeenCalledWith('n-visible');

    rerender(
      <SpatialCanvas
        {...props}
        liftedNodeId="n-visible"
        dockedNodeId={null}
      />,
    );
    expect(screen.getByTestId('canvas-lift-overlay')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onSetLiftedNode).toHaveBeenCalledWith(null);

    rerender(
      <SpatialCanvas
        {...props}
        liftedNodeId={null}
        dockedNodeId="n-visible"
      />,
    );
    expect(screen.getByTestId('canvas-docked-column')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onSetDockedNode).toHaveBeenCalledWith(null);
  });

  it('ignora atalhos de zoom quando o foco esta em um input editavel', () => {
    const { props } = renderCanvas({
      renderNodeContent: () => <input aria-label="campo-teste" />,
    });

    const input = screen.getByLabelText('campo-teste');
    fireEvent.keyDown(input, { key: '=', ctrlKey: true });
    expect(props.onCameraChange).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: '=', ctrlKey: true });
    expect(props.onCameraChange).toHaveBeenCalledTimes(1);
  });

  it('ignora Escape e atalhos quando ha modal aria-modal aberta', () => {
    const { props } = renderCanvas({
      liftedNodeId: 'n-visible',
      dockedNodeId: null,
    });

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);

    try {
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.keyDown(window, { key: '=', ctrlKey: true });
      expect(props.onSetLiftedNode).not.toHaveBeenCalled();
      expect(props.onSetDockedNode).not.toHaveBeenCalled();
      expect(props.onCameraChange).not.toHaveBeenCalled();
    } finally {
      modal.remove();
    }
  });

  it('nao da pan no canvas com wheel sem Ctrl/Meta dentro de terminal, mas permite zoom com Ctrl', () => {
    const { props } = renderCanvas({
      renderNodeContent: () => (
        <div data-terminal-input="true" data-testid="term-area">
          terminal
        </div>
      ),
    });

    const termArea = screen.getByTestId('term-area');
    fireEvent.wheel(termArea, { deltaY: 120 });
    expect(props.onCameraChange).not.toHaveBeenCalled();

    fireEvent.wheel(termArea, { deltaY: -120, ctrlKey: true });
    expect(props.onCameraChange).toHaveBeenCalledTimes(1);
  });

  it('abre menu de providers com status discreto, cria no do provider selecionado e fecha no Escape sem sair do Lift', () => {
    const onRefreshProviders = vi.fn();
    const { props } = renderCanvas({
      liftedNodeId: 'n-visible',
      onRefreshProviders,
      providers: [
        {
          id: 'agy',
          kind: 'agy',
          label: 'Antigravity CLI',
          installed: true,
          executablePath: 'C:\\bin\\agy.exe',
          supportsLogin: true,
          supportsModelFlag: true,
          status: { state: 'authenticated' },
        },
        {
          id: 'claude',
          kind: 'claudeCode',
          label: 'Claude Code',
          installed: true,
          executablePath: 'C:\\Users\\João\\claude.exe',
          supportsLogin: true,
          supportsModelFlag: true,
          status: { state: 'unauthenticated' },
        },
        {
          id: 'gemini',
          kind: 'geminiCli',
          label: 'Gemini CLI',
          installed: false,
          executablePath: null,
          supportsLogin: false,
          supportsModelFlag: true,
          status: { state: 'notInstalled' },
        },
      ],
    });

    fireEvent.click(screen.getByTestId('provider-menu-trigger'));
    expect(screen.getByTestId('provider-menu-popover')).toBeInTheDocument();
    expect(screen.getByTestId('provider-menu-item-claude')).toHaveTextContent(
      'Deslogado',
    );
    expect(screen.getByTestId('provider-menu-item-gemini')).toHaveTextContent(
      'Não instalado',
    );

    // Escape fecha o menu sem fechar o modo Lift
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('provider-menu-popover')).not.toBeInTheDocument();
    expect(props.onSetLiftedNode).not.toHaveBeenCalled();

    // Reabre e seleciona Claude Code -> abre modal Novo Terminal pre-selecionado
    fireEvent.click(screen.getByTestId('provider-menu-trigger'));
    fireEvent.click(screen.getByTestId('provider-menu-item-claude'));

    expect(screen.queryByTestId('provider-menu-popover')).not.toBeInTheDocument();
    expect(screen.getByTestId('create-terminal-modal')).toBeInTheDocument();
    expect(
      screen.getByTestId('terminal-modal-provider-claude'),
    ).toHaveAttribute('aria-pressed', 'true');

    // Escape fecha o modal sem fechar o modo Lift
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.queryByTestId('create-terminal-modal'),
    ).not.toBeInTheDocument();
    expect(props.onSetLiftedNode).not.toHaveBeenCalled();

    // Reabre via menu, renomeia e confirma criacao
    fireEvent.click(screen.getByTestId('provider-menu-trigger'));
    fireEvent.click(screen.getByTestId('provider-menu-item-claude'));
    fireEvent.change(screen.getByTestId('terminal-modal-name-input'), {
      target: { value: 'Revisor Claude' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));

    expect(props.onAddNode).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'agent',
        title: 'Revisor Claude',
        provider: expect.objectContaining({
          kind: 'claudeCode',
          label: 'Claude Code',
        }),
        metadata: expect.objectContaining({
          providerId: 'claude',
        }),
      }),
    );
    expect(
      screen.queryByTestId('create-terminal-modal'),
    ).not.toBeInTheDocument();
  });

  it('abre modal Novo Terminal pelos botoes rapidos da barra e permite renomear no inline', () => {
    const onRenameNode = vi.fn(() => ({ ok: true }));
    const { props } = renderCanvas({ onRenameNode });

    fireEvent.click(screen.getByRole('button', { name: 'Novo terminal agy' }));
    expect(screen.getByTestId('terminal-modal-provider-agy')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.change(screen.getByTestId('terminal-modal-name-input'), {
      target: { value: 'Dev' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    expect(props.onAddNode).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'agent',
        title: 'Dev',
        metadata: expect.objectContaining({ providerId: 'agy' }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Novo terminal Shell' }));
    expect(screen.getByTestId('terminal-modal-provider-shell')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    expect(props.onAddNode).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'terminal',
        title: 'Shell 3',
        metadata: expect.objectContaining({ providerId: 'shell' }),
      }),
    );

    // Renomear inline no card sem acionar Lift
    fireEvent.click(screen.getByTestId('canvas-node-rename-btn-n-visible'));
    const renameInput = screen.getByTestId(
      'canvas-node-rename-input-n-visible',
    );
    fireEvent.change(renameInput, { target: { value: 'QA Terminal' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });

    expect(onRenameNode).toHaveBeenCalledWith('n-visible', 'QA Terminal');
    expect(props.onToggleLiftNode).not.toHaveBeenCalled();
  });

  it('cria novo Band centralizado englobando apenas nos sem Band cujo centro esta dentro', () => {
    const onAddBand = vi.fn();
    const claimedNode: CanvasNode = {
      id: 'n-claimed',
      title: 'Ja em Band',
      kind: 'agent',
      x: 500,
      y: 260,
      width: 200,
      height: 160,
      provider: null,
      contentRef: null,
      metadata: {},
    };
    const freeInside: CanvasNode = {
      id: 'n-free',
      title: 'Livre Dentro',
      kind: 'agent',
      x: 420,
      y: 240,
      width: 200,
      height: 160,
      provider: null,
      contentRef: null,
      metadata: {},
    };
    const floor = createFloor([claimedNode, freeInside, offScreenNode]);
    floor.bands = [
      {
        id: 'band-existing',
        title: 'Existente',
        color: 'zinc',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        collapsed: false,
        nodeIds: ['n-claimed'],
      },
    ];

    renderCanvas({ floor, onAddBand });
    fireEvent.click(screen.getByTestId('add-band-btn'));

    expect(onAddBand).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Band 2',
        color: 'zinc',
        collapsed: false,
        nodeIds: ['n-free'],
      }),
    );
  });

  it('nao fecha Lift nem selecao de cabo no Escape quando popover de Band esta aberto', () => {
    const onSelectEdge = vi.fn();
    const { props } = renderCanvas({
      liftedNodeId: 'n-visible',
      selectedEdgeId: 'e-1',
      onSelectEdge,
      overlayLayer: <div data-band-popover-open="true" />,
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onSetLiftedNode).not.toHaveBeenCalled();
    expect(onSelectEdge).not.toHaveBeenCalled();
  });
});
