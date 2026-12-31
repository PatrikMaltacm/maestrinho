import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { useAppStore } from './store/useAppStore';
import { WORKSPACE_SCHEMA_VERSION, type Workspace } from './types/workspace';
import * as workspaceClient from './lib/workspaceClient';
import * as projectsClient from './lib/projectsClient';
import * as floorsClient from './lib/floorsClient';
import * as sessionsClient from './lib/sessionsClient';

vi.mock('./lib/workspaceClient', () => ({
  pickProjectRoot: vi.fn(),
  openWorkspace: vi.fn(),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
}));

vi.mock('./lib/projectsClient', async () => {
  const actual = await vi.importActual<typeof import('./lib/projectsClient')>(
    './lib/projectsClient',
  );
  return {
    ...actual,
    listProjects: vi.fn(),
    upsertProject: vi.fn(),
    setActiveProject: vi.fn(),
    removeProject: vi.fn(),
  };
});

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

vi.mock('./lib/sessionsClient', async () => {
  const actual = await vi.importActual<typeof import('./lib/sessionsClient')>(
    './lib/sessionsClient',
  );
  return {
    ...actual,
    onSessionBound: vi.fn(async () => () => undefined),
  };
});

const mockedPick = vi.mocked(workspaceClient.pickProjectRoot);
const mockedOpen = vi.mocked(workspaceClient.openWorkspace);
const mockedSave = vi.mocked(workspaceClient.saveWorkspace);
const mockedListProjects = vi.mocked(projectsClient.listProjects);
const mockedUpsertProject = vi.mocked(projectsClient.upsertProject);
const mockedSetActiveProject = vi.mocked(projectsClient.setActiveProject);
const mockedRemoveProject = vi.mocked(projectsClient.removeProject);
const mockedListFloors = vi.mocked(floorsClient.listFloors);
const mockedCreateFloor = vi.mocked(floorsClient.createFloor);
const mockedRemoveFloor = vi.mocked(floorsClient.removeFloor);
const mockedOnSessionBound = vi.mocked(sessionsClient.onSessionBound);

function createSampleWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    id: 'ws-1',
    name: 'Café',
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
    ...overrides,
  };
}

describe('App — Sidebar de Projetos, Persistência e Drawer de Floors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mockedListProjects.mockResolvedValue({
      schemaVersion: 1,
      activeProjectId: null,
      projects: [],
    });
    useAppStore.setState({
      appName: 'maestrinho',
      isReady: true,
      projects: [],
      activeProjectId: null,
      projectsBootstrapped: false,
      createProjectOpen: false,
      workspace: null,
      worktrees: [],
      isBusy: false,
      error: null,
      createFloorOpen: false,
      pendingRemoveFloorId: null,
    });
  });

  it('auto-restaura o projeto ativo salvo ao abrir o app', async () => {
    const ws = createSampleWorkspace({ name: 'Meu Café' });
    mockedListProjects.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-1',
      projects: [
        {
          id: 'proj-1',
          name: 'Meu Café',
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    mockedOpen.mockResolvedValueOnce(ws);
    mockedListFloors.mockResolvedValueOnce([]);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Café',
      );
    });
    expect(mockedOpen).toHaveBeenCalledWith(ws.projectRoot, 'Meu Café');
    expect(screen.getByTestId('workspace-sidebar')).toHaveTextContent('Meu Café');
    expect(screen.getByTestId('floors-sidebar')).toHaveAttribute(
      'data-collapsed',
      'true',
    );
  });

  it('mantem lista de projetos visivel e exibe erro dispensavel quando diretorio salvo falha', async () => {
    mockedListProjects.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-lost',
      projects: [
        {
          id: 'proj-lost',
          name: 'Projeto Movido',
          projectRoot: 'D:\\Movido\\Repo',
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    mockedOpen.mockRejectedValueOnce({
      code: 'invalidProjectRoot',
      message: 'diretório não encontrado',
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'diretório não encontrado',
      );
    });
    expect(screen.getByTestId('workspace-sidebar')).toHaveTextContent(
      'Projeto Movido',
    );
    expect(screen.queryByTestId('floors-sidebar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dispensar erro' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('cria projeto via CreateProjectModal sugerindo e permitindo editar o nome', async () => {
    const ws = createSampleWorkspace({
      id: 'ws-custom',
      name: 'App Renomeado',
      projectRoot: 'D:\\Área de Projetos\\Café',
    });
    mockedPick.mockResolvedValueOnce(ws.projectRoot);
    mockedOpen.mockResolvedValueOnce(ws);
    mockedUpsertProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-custom',
      projects: [
        {
          id: 'proj-custom',
          name: 'App Renomeado',
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    mockedListFloors.mockResolvedValueOnce([]);

    render(<App />);
    expect(
      screen.getByRole('heading', { name: 'maestrinho' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Novo projeto' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Selecionar pasta' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Diretório do projeto')).toHaveValue(
        'D:\\Área de Projetos\\Café',
      );
    });
    expect(screen.getByLabelText('Nome do projeto')).toHaveValue('Café');

    fireEvent.change(screen.getByLabelText('Nome do projeto'), {
      target: { value: 'App Renomeado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar projeto' }));

    await waitFor(() => {
      expect(mockedOpen).toHaveBeenCalledWith(
        'D:\\Área de Projetos\\Café',
        'App Renomeado',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Área de Projetos\\Café',
      );
    });
    expect(mockedUpsertProject).toHaveBeenCalledWith(
      'D:\\Área de Projetos\\Café',
      'App Renomeado',
    );
    expect(screen.getByTestId('workspace-sidebar')).toHaveTextContent(
      'App Renomeado',
    );
  });

  it('alterna e remove projetos na sidebar esquerda', async () => {
    const wsA = createSampleWorkspace({
      id: 'ws-a',
      name: 'Alpha',
      projectRoot: 'D:\\Projetos\\Alpha',
    });
    const wsB = createSampleWorkspace({
      id: 'ws-b',
      name: 'Beta',
      projectRoot: 'D:\\Projetos\\Beta',
    });
    useAppStore.setState({
      projectsBootstrapped: true,
      projects: [
        {
          id: 'proj-a',
          name: 'Alpha',
          projectRoot: wsA.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
        {
          id: 'proj-b',
          name: 'Beta',
          projectRoot: wsB.projectRoot,
          lastOpenedAt: '2026-12-23T00:01:00Z',
        },
      ],
      activeProjectId: 'proj-a',
      workspace: wsA,
    });
    mockedOpen.mockResolvedValueOnce(wsB);
    mockedListFloors.mockResolvedValue([]);
    mockedSetActiveProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-b',
      projects: [
        {
          id: 'proj-a',
          name: 'Alpha',
          projectRoot: wsA.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
        {
          id: 'proj-b',
          name: 'Beta',
          projectRoot: wsB.projectRoot,
          lastOpenedAt: '2026-12-23T00:02:00Z',
        },
      ],
    });
    mockedRemoveProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-a',
      projects: [
        {
          id: 'proj-a',
          name: 'Alpha',
          projectRoot: wsA.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    mockedOpen.mockResolvedValueOnce(wsA);

    render(<App />);

    const sidebar = screen.getByTestId('workspace-sidebar');
    expect(sidebar).not.toHaveTextContent('Ground Floor');
    expect(sidebar).not.toHaveTextContent('Floors');

    fireEvent.click(within(sidebar).getByRole('button', { name: /^Beta/ }));
    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Beta',
      );
    });
    expect(mockedSetActiveProject).toHaveBeenCalledWith('proj-b');

    fireEvent.click(
      within(sidebar).getByRole('button', { name: 'Remover projeto Beta' }),
    );
    await waitFor(() => {
      expect(mockedRemoveProject).toHaveBeenCalledWith('proj-b');
    });
    await waitFor(() => {
      expect(screen.getByTestId('active-floor-cwd')).toHaveTextContent(
        'D:\\Projetos\\Alpha',
      );
    });
    expect(sidebar).not.toHaveTextContent('Beta');
  });

  it('inicia FloorsSidebar minimizada, expande persistindo estado, cria/alterna/remove Floor preservando camera/nos', async () => {
    const ws = createSampleWorkspace();
    useAppStore.setState({
      projectsBootstrapped: true,
      projects: [
        {
          id: 'proj-1',
          name: ws.name,
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
      activeProjectId: 'proj-1',
      workspace: ws,
    });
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

    const projectsSidebar = screen.getByTestId('workspace-sidebar');
    const floorsSidebar = screen.getByTestId('floors-sidebar');
    const toolbar = screen.getByTestId('canvas-top-toolbar');

    expect(projectsSidebar).toBeInTheDocument();
    expect(floorsSidebar).toBeInTheDocument();
    expect(floorsSidebar).toHaveAttribute('data-collapsed', 'true');
    expect(toolbar).toContainElement(
      screen.getByRole('button', { name: 'Novo terminal agy' }),
    );
    expect(projectsSidebar).not.toContainElement(
      screen.getByRole('button', { name: 'Novo terminal agy' }),
    );

    // Expandir FloorsSidebar e verificar persistência em localStorage
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Floors' }));
    expect(floorsSidebar).toHaveAttribute('data-collapsed', 'false');
    expect(
      window.localStorage.getItem('maestrinho.floorsSidebar.collapsed'),
    ).toBe('false');

    // Toggle recolher/expandir barra de projetos
    fireEvent.click(
      screen.getByRole('button', { name: 'Recolher barra lateral' }),
    );
    expect(projectsSidebar).toHaveAttribute('data-collapsed', 'true');
    fireEvent.click(
      screen.getByRole('button', { name: 'Expandir barra lateral' }),
    );
    expect(projectsSidebar).toHaveAttribute('data-collapsed', 'false');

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
    fireEvent.click(
      within(floorsSidebar).getByRole('button', { name: /Ground Floor/ }),
    );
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

  it('escuta session:bound filtrando por projectRoot, deduplica e faz flush de save pendente em beforeunload/unmount', async () => {
    let sessionBoundHandler:
      | ((event: sessionsClient.SessionBoundEvent) => void)
      | null = null;
    const unlistenSpy = vi.fn();
    mockedOnSessionBound.mockImplementationOnce(async (handler) => {
      sessionBoundHandler = handler;
      return unlistenSpy;
    });
    mockedSave.mockResolvedValue(undefined);

    const ws = createSampleWorkspace();
    ws.floors[0]!.nodes.push({
      id: 'n2',
      title: 'QA',
      kind: 'agent',
      x: 320,
      y: 0,
      width: 300,
      height: 200,
      provider: null,
      contentRef: null,
      metadata: { providerSessionId: 'sess-deterministic' },
    });

    useAppStore.setState({
      projectsBootstrapped: true,
      projects: [
        {
          id: 'proj-1',
          name: ws.name,
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
      activeProjectId: 'proj-1',
      workspace: ws,
    });

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(sessionBoundHandler).not.toBeNull();
    });

    // Evento de outro projectRoot deve ser ignorado.
    act(() => {
      sessionBoundHandler?.({
        projectRoot: 'D:\\Projetos\\Outro',
        floorId: 'floor-ground',
        nodeId: 'n1',
        providerSessionId: 'sess-other-project',
      });
    });
    expect(
      useAppStore.getState().workspace?.floors[0]?.nodes[0]?.metadata
        .providerSessionId,
    ).toBeUndefined();
    expect(mockedSave).not.toHaveBeenCalled();

    // Evento do mesmo projectRoot atualiza n1, remove duplicata de n2 e salva imediatamente.
    act(() => {
      sessionBoundHandler?.({
        projectRoot: ws.projectRoot,
        floorId: 'floor-ground',
        nodeId: 'n1',
        providerSessionId: 'sess-deterministic',
      });
    });
    expect(
      useAppStore.getState().workspace?.floors[0]?.nodes[0]?.metadata
        .providerSessionId,
    ).toBe('sess-deterministic');
    expect(
      useAppStore.getState().workspace?.floors[0]?.nodes[1]?.metadata
        .providerSessionId,
    ).toBeUndefined();
    expect(mockedSave).toHaveBeenCalledTimes(1);

    // Alteracao com debounce pendente deve ser persistida no beforeunload (sem descartar).
    act(() => {
      useAppStore.getState().moveCanvasNode('n1', 75, 50);
    });
    expect(mockedSave).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('beforeunload'));
    expect(mockedSave).toHaveBeenCalledTimes(2);

    // Alteracao pendente tambem faz flush no unmount e remove listener.
    act(() => {
      useAppStore.getState().moveCanvasNode('n1', 90, 60);
    });
    expect(mockedSave).toHaveBeenCalledTimes(2);
    unmount();
    expect(mockedSave).toHaveBeenCalledTimes(3);
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
  });

  it('shows version and opens SettingsModal from sidebar footer', async () => {
    const ws = createSampleWorkspace();
    mockedListProjects.mockResolvedValue({
      schemaVersion: 1,
      activeProjectId: 'p1',
      projects: [
        {
          id: 'p1',
          name: ws.name,
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    mockedOpen.mockResolvedValue(ws);
    mockedListFloors.mockResolvedValue([]);

    render(<App />);

    const settingsBtn = await screen.findByTestId('sidebar-settings-btn');
    expect(screen.getByTestId('sidebar-version')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument();

    fireEvent.click(settingsBtn);
    expect(await screen.findByTestId('settings-modal')).toBeInTheDocument();
    expect(
      screen.getByTestId('settings-check-updates-btn'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-close-btn'));
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument();
  });
});
