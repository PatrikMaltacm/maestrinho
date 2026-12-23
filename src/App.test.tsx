import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { useAppStore } from './store/useAppStore';
import { WORKSPACE_SCHEMA_VERSION, type Workspace } from './types/workspace';
import * as workspaceClient from './lib/workspaceClient';
import * as floorsClient from './lib/floorsClient';

vi.mock('./lib/workspaceClient', () => ({
  pickProjectRoot: vi.fn(),
  openWorkspace: vi.fn(),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
}));

vi.mock('./lib/floorsClient', async () => {
  const actual = await vi.importActual<typeof import('./lib/floorsClient')>(
    './lib/floorsClient',
  );
  return {
    ...actual,
    listFloors: vi.fn(),
    createFloor: vi.fn(),
    removeFloor: vi.fn(),
    pruneFloors: vi.fn(),
  };
});

vi.mock('./components/TerminalNode', () => ({
  TerminalNode: ({ node }: { node: { id: string } }) => (
    <div data-testid={`mock-terminal-${node.id}`} data-terminal-input="true">
      terminal
    </div>
  ),
}));

vi.mock('./lib/providersClient', async () => {
  const actual = await vi.importActual<typeof import('./lib/providersClient')>(
    './lib/providersClient',
  );
  return {
    ...actual,
    listProviders: vi.fn(async () => []),
    checkProviderStatus: vi.fn(async () => ({ state: 'notInstalled' })),
  };
});

const mockedPick = vi.mocked(workspaceClient.pickProjectRoot);
const mockedOpen = vi.mocked(workspaceClient.openWorkspace);
const mockedSave = vi.mocked(workspaceClient.saveWorkspace);
const mockedListFloors = vi.mocked(floorsClient.listFloors);
const mockedCreateFloor = vi.mocked(floorsClient.createFloor);
const mockedRemoveFloor = vi.mocked(floorsClient.removeFloor);

function createSampleWorkspace(): Workspace {
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    id: 'ws-1',
    name: 'maestrinho',
    projectRoot: 'D:\\Projetos\\Café',
    activeFloorId: 'floor-ground',
    createdAt: '2026-12-23T00:00:00Z',
    updatedAt: '2026-12-23T00:00:00Z',
    floors: [
      {
        id: 'floor-ground',
        name: 'Ground Floor',
        kind: 'ground',
        workdir: '.',
        branch: 'main',
        camera: { x: 42, y: -10, zoom: 1.5 },
        nodes: [
          {
            id: 'n1',
            title: 'Dev',
            kind: 'agent',
            x: 0,
            y: 0,
            width: 300,
            height: 200,
            provider: null,
            contentRef: null,
            metadata: {},
          },
        ],
        edges: [],
      },
    ],
  };
}

describe('App — seleção de projeto e Floors Lite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      appName: 'maestrinho',
      isReady: true,
      workspace: null,
      worktrees: [],
      isBusy: false,
      error: null,
      createFloorOpen: false,
      pendingRemoveFloorId: null,
    });
  });

  it('exibe estado vazio e abre pasta de projeto com sucesso', async () => {
    const ws = createSampleWorkspace();
    mockedPick.mockResolvedValueOnce(ws.projectRoot);
    mockedOpen.mockResolvedValueOnce(ws);
    mockedListFloors.mockResolvedValueOnce([
      {
        path: 'D:/Projetos/Café',
        head: 'abc',
        branch: 'main',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: true,
      },
    ]);

    render(<App />);
    expect(
      screen.getByRole('heading', { name: 'maestrinho' }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Selecionar pasta do projeto' }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Café',
      );
    });
    expect(
      screen.queryByRole('button', { name: 'Remover floor Ground Floor' }),
    ).not.toBeInTheDocument();
  });

  it('exibe erro estruturado quando workspace_open falha', async () => {
    mockedPick.mockResolvedValueOnce('D:\\Projetos\\Quebrado');
    mockedOpen.mockRejectedValueOnce({
      code: 'corrupted',
      message: 'workspace.json corrompido',
    });

    render(<App />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Selecionar pasta do projeto' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'workspace.json corrompido',
      );
    });
    expect(
      screen.getByRole('button', { name: 'Selecionar pasta do projeto' }),
    ).toBeInTheDocument();
  });

  it('cria Floor com validacao, alterna preservando camera/nos e remove com confirmacao', async () => {
    const ws = createSampleWorkspace();
    useAppStore.setState({ workspace: ws });
    mockedSave.mockResolvedValue(undefined);
    mockedListFloors.mockResolvedValue([
      {
        path: 'D:/Projetos/Café',
        head: 'abc',
        branch: 'main',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: true,
      },
      {
        path: 'D:/Projetos/Café/.worktrees/feat-auth',
        head: 'def',
        branch: 'feat/auth',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: false,
      },
    ]);
    mockedCreateFloor.mockResolvedValueOnce({
      worktree: {
        path: 'D:\\Projetos\\Café\\.worktrees\\feat-auth',
        head: 'def',
        branch: 'feat/auth',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: false,
      },
      copiedEnv: true,
    });
    mockedRemoveFloor.mockResolvedValueOnce({ details: [] });

    render(<App />);

    // Validar nova arquitetura visual Maestri: sidebar exclusiva de Floors + barra central de criação
    const sidebar = screen.getByTestId('workspace-sidebar');
    const toolbar = screen.getByTestId('canvas-top-toolbar');
    expect(sidebar).toBeInTheDocument();
    expect(toolbar).toBeInTheDocument();
    expect(toolbar).toContainElement(
      screen.getByRole('button', { name: 'Novo terminal agy' }),
    );
    expect(toolbar).toContainElement(
      screen.getByRole('button', { name: 'Novo terminal Shell' }),
    );
    expect(toolbar).toContainElement(
      screen.getByRole('button', { name: 'Nova nota Markdown' }),
    );
    expect(sidebar).not.toContainElement(
      screen.getByRole('button', { name: 'Novo terminal agy' }),
    );

    // Toggle recolher/expandir sidebar
    fireEvent.click(screen.getByRole('button', { name: 'Recolher barra lateral' }));
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Expandir barra lateral' }));
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');

    // Abrir modal e testar validação de branch inválida
    fireEvent.click(screen.getByRole('button', { name: 'Novo Floor' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Nome do Floor'), {
      target: { value: 'Auth' },
    });
    fireEvent.change(screen.getByLabelText('Branch'), {
      target: { value: '--invalid' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar Floor' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Branch/i);
    expect(mockedCreateFloor).not.toHaveBeenCalled();

    // Preencher branch válida, conferir preview e copiar .env
    fireEvent.change(screen.getByLabelText('Branch'), {
      target: { value: 'feat/auth' },
    });
    expect(screen.getByTestId('worktree-path-preview')).toHaveTextContent(
      'D:\\Projetos\\Café\\.worktrees\\feat-auth',
    );
    fireEvent.click(
      screen.getByLabelText('Copiar .env da pasta principal (se existir)'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Criar Floor' }));

    await waitFor(() => {
      expect(mockedCreateFloor).toHaveBeenCalledWith({
        projectRoot: 'D:\\Projetos\\Café',
        branch: 'feat/auth',
        path: '.worktrees/feat-auth',
        baseRef: null,
        copyEnv: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Café\\.worktrees\\feat-auth',
      );
    });
    expect(screen.getByTestId('canvas-zoom-label')).toHaveTextContent('100%');
    expect(screen.getByTestId('canvas-node-count')).toHaveTextContent('0');

    // Alternar para Ground Floor e confirmar que câmera/nós foram preservados
    fireEvent.click(screen.getByRole('button', { name: /Ground Floor/ }));
    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Café',
      );
    });
    expect(screen.getByTestId('canvas-zoom-label')).toHaveTextContent('150%');
    expect(screen.getByTestId('canvas-node-count')).toHaveTextContent('1');

    // Remover Floor Auth exige confirmação explícita
    fireEvent.click(
      screen.getByRole('button', { name: 'Remover floor Auth' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Remover Floor “Auth”?' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remover Floor' }));

    await waitFor(() => {
      expect(mockedRemoveFloor).toHaveBeenCalledWith({
        projectRoot: 'D:\\Projetos\\Café',
        floorId: 'floor-auth',
        worktreePath: '.worktrees/feat-auth',
        force: false,
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Remover floor Auth' }),
      ).not.toBeInTheDocument();
    });
  });
});
