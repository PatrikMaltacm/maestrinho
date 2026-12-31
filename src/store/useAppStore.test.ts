import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORKSPACE_SAVE_DEBOUNCE_MS,
  cancelPendingWorkspaceSave,
  flushPendingWorkspaceSave,
  useAppStore,
} from './useAppStore';
import { WORKSPACE_SCHEMA_VERSION, type Workspace } from '../types/workspace';
import * as workspaceClient from '../lib/workspaceClient';
import * as projectsClient from '../lib/projectsClient';
import * as floorsClient from '../lib/floorsClient';
import * as brokerClient from '../lib/brokerClient';
import * as sessionsClient from '../lib/sessionsClient';

vi.mock('../lib/workspaceClient', () => ({
  pickProjectRoot: vi.fn(),
  openWorkspace: vi.fn(),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
}));

vi.mock('../lib/projectsClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/projectsClient')>(
    './../lib/projectsClient',
  );
  return {
    ...actual,
    listProjects: vi.fn(),
    upsertProject: vi.fn(),
    setActiveProject: vi.fn(),
    removeProject: vi.fn(),
  };
});

vi.mock('../lib/floorsClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/floorsClient')>(
    './../lib/floorsClient',
  );
  return {
    ...actual,
    listFloors: vi.fn(),
    createFloor: vi.fn(),
    removeFloor: vi.fn(),
    pruneFloors: vi.fn(),
  };
});

vi.mock('../lib/brokerClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/brokerClient')>(
    './../lib/brokerClient',
  );
  return {
    ...actual,
    getBrokerSnapshot: vi.fn(),
    approveBrokerMessage: vi.fn(),
    rejectBrokerMessage: vi.fn(),
  };
});

vi.mock('../lib/sessionsClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/sessionsClient')>(
    './../lib/sessionsClient',
  );
  return {
    ...actual,
    readSessionScrollback: vi.fn(),
    clearSessionScrollback: vi.fn(async () => undefined),
    cleanupOrphanSessions: vi.fn(async () => 0),
    listAgyConversations: vi.fn(async () => []),
  };
});

const mockedOpen = vi.mocked(workspaceClient.openWorkspace);
const mockedSave = vi.mocked(workspaceClient.saveWorkspace);
const mockedListProjects = vi.mocked(projectsClient.listProjects);
const mockedUpsertProject = vi.mocked(projectsClient.upsertProject);
const mockedSetActiveProject = vi.mocked(projectsClient.setActiveProject);
const mockedRemoveProject = vi.mocked(projectsClient.removeProject);
const mockedListFloors = vi.mocked(floorsClient.listFloors);
const mockedCreateFloor = vi.mocked(floorsClient.createFloor);
const mockedRemoveFloor = vi.mocked(floorsClient.removeFloor);
const mockedGetBrokerSnapshot = vi.mocked(brokerClient.getBrokerSnapshot);
const mockedClearScrollback = vi.mocked(sessionsClient.clearSessionScrollback);
const mockedCleanupOrphans = vi.mocked(sessionsClient.cleanupOrphanSessions);

function makeWorkspace(): Workspace {
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    id: 'ws-1',
    name: 'maestrinho',
    projectRoot: 'D:\\Projetos\\Repo',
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
        camera: { x: 0, y: 0, zoom: 1 },
        nodes: [],
        edges: [],
      },
    ],
  };
}

describe('useAppStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cancelPendingWorkspaceSave();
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
      liftedNodeId: null,
      dockedNodeId: null,
    });
  });

  afterEach(() => {
    cancelPendingWorkspaceSave();
    vi.useRealTimers();
  });

  it('expoe estado inicial padrao', () => {
    const state = useAppStore.getState();

    expect(state.appName).toBe('maestrinho');
    expect(state.isReady).toBe(true);
  });

  it('atualiza o estado de prontidao', () => {
    useAppStore.getState().setReady(false);

    expect(useAppStore.getState().isReady).toBe(false);
  });

  it('desfaz worktree sem force quando saveWorkspace falha apos createFloor', async () => {
    const ws = makeWorkspace();
    useAppStore.setState({ workspace: ws, createFloorOpen: true });
    mockedCreateFloor.mockResolvedValueOnce({
      worktree: {
        path: 'D:\\Projetos\\Repo\\.worktrees\\feat-auth',
        head: 'abc',
        branch: 'feat/auth',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: false,
      },
      copiedEnv: false,
    });
    mockedSave.mockRejectedValueOnce({
      code: 'io',
      message: 'arquivo somente leitura',
    });
    mockedRemoveFloor.mockResolvedValueOnce({ details: [] });
    mockedListFloors.mockResolvedValueOnce([]);

    const ok = await useAppStore.getState().createNewFloor({
      name: 'Auth',
      branch: 'feat/auth',
      copyEnv: false,
    });

    expect(ok).toBe(false);
    expect(mockedRemoveFloor).toHaveBeenCalledWith({
      projectRoot: ws.projectRoot,
      floorId: 'floor-auth',
      worktreePath: '.worktrees/feat-auth',
      force: false,
    });
    expect(useAppStore.getState().workspace?.floors).toHaveLength(1);
    expect(useAppStore.getState().error).toMatch(/desfeita/i);
    expect(useAppStore.getState().error).toMatch(/arquivo somente leitura/);
  });

  it('avisa caminho remanescente e atualiza worktrees quando rollback de createFloor falha', async () => {
    const ws = makeWorkspace();
    useAppStore.setState({ workspace: ws, createFloorOpen: true });
    mockedCreateFloor.mockResolvedValueOnce({
      worktree: {
        path: 'D:\\Projetos\\Repo\\.worktrees\\feat-env',
        head: 'abc',
        branch: 'feat/env',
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
    mockedSave.mockRejectedValueOnce({ code: 'io', message: 'disk locked' });
    mockedRemoveFloor.mockRejectedValueOnce({
      code: 'gitFailed',
      message: 'contains untracked .env',
    });
    mockedListFloors.mockResolvedValueOnce([
      {
        path: 'D:/Projetos/Repo/.worktrees/feat-env',
        head: 'abc',
        branch: 'feat/env',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: false,
      },
    ]);

    const ok = await useAppStore.getState().createNewFloor({
      name: 'Env',
      branch: 'feat/env',
      copyEnv: true,
    });

    expect(ok).toBe(false);
    expect(mockedListFloors).toHaveBeenCalledWith(ws.projectRoot);
    expect(useAppStore.getState().worktrees).toHaveLength(1);
    expect(useAppStore.getState().error).toContain('.worktrees/feat-env');
    expect(useAppStore.getState().error).toMatch(/permanece/i);
  });

  it('fecha dialogo, atualiza worktrees e avisa quando saveWorkspace falha apos removeFloor', async () => {
    const ws = makeWorkspace();
    ws.floors.push({
      id: 'floor-auth',
      name: 'Auth',
      kind: 'worktree',
      workdir: '.worktrees/feat-auth',
      branch: 'feat/auth',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    });
    ws.activeFloorId = 'floor-auth';

    useAppStore.setState({
      workspace: ws,
      pendingRemoveFloorId: 'floor-auth',
    });
    mockedRemoveFloor.mockResolvedValueOnce({ details: [] });
    mockedSave.mockRejectedValueOnce({ code: 'io', message: 'permission denied' });
    mockedListFloors.mockResolvedValueOnce([]);

    const ok = await useAppStore.getState().confirmRemoveFloor('floor-auth', false);

    expect(ok).toBe(false);
    expect(mockedListFloors).toHaveBeenCalledWith(ws.projectRoot);
    expect(useAppStore.getState().pendingRemoveFloorId).toBeNull();
    expect(useAppStore.getState().workspace?.activeFloorId).toBe('floor-ground');
    expect(useAppStore.getState().error).toMatch(/já foi removida do disco/i);
    expect(useAppStore.getState().error).toMatch(/permission denied/);
  });

  it('persiste camera/nos com debounce e cancela timer ao trocar de projeto', async () => {
    vi.useFakeTimers();
    const wsA = makeWorkspace();
    const wsB: Workspace = {
      ...makeWorkspace(),
      id: 'ws-b',
      name: 'outro',
      projectRoot: 'D:\\Projetos\\Outro',
    };
    mockedSave.mockResolvedValue(undefined);
    mockedOpen.mockResolvedValueOnce(wsB);
    mockedListFloors.mockResolvedValueOnce([]);

    useAppStore.setState({ workspace: wsA });
    useAppStore.getState().addCanvasNode({
      id: 'n1',
      title: 'Term',
      kind: 'terminal',
      x: 10,
      y: 20,
      width: 400,
      height: 300,
      provider: null,
      contentRef: null,
      metadata: {},
    });
    useAppStore.getState().moveCanvasNode('n1', 50, 60);
    useAppStore.getState().resizeCanvasNode('n1', 10, 10);
    expect(mockedSave).not.toHaveBeenCalled();

    const movedNode = useAppStore.getState().workspace?.floors[0]?.nodes[0];
    expect(movedNode?.x).toBe(50);
    expect(movedNode?.width).toBe(180);

    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(1);
    expect(mockedSave).toHaveBeenCalledWith(wsA.projectRoot, expect.any(Object));

    // Agendar novo save em wsA e trocar para wsB antes do debounce disparar
    mockedSave.mockClear();
    useAppStore.getState().setActiveFloorCamera({ x: 99, y: 11, zoom: 1.2 });
    await useAppStore.getState().openProjectByPath(wsB.projectRoot);
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS * 2);
    expect(mockedSave).not.toHaveBeenCalled();
  });

  it('gerencia Lift, Dock e limpeza ao remover no conectado', () => {
    const ws = makeWorkspace();
    ws.floors[0]?.nodes.push({
      id: 'n1',
      title: 'Term',
      kind: 'terminal',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      provider: null,
      contentRef: null,
      metadata: {},
    });
    useAppStore.setState({ workspace: ws });

    useAppStore.getState().toggleLiftNode('n1');
    expect(useAppStore.getState().liftedNodeId).toBe('n1');

    useAppStore.getState().setDockedNode('n1');
    expect(useAppStore.getState().liftedNodeId).toBeNull();
    expect(useAppStore.getState().dockedNodeId).toBe('n1');

    useAppStore.getState().removeCanvasNode('n1');
    expect(useAppStore.getState().dockedNodeId).toBeNull();
    expect(useAppStore.getState().workspace?.floors[0]?.nodes).toHaveLength(0);
  });

  it('gerencia cabos direcionais, gate manual, trafego e limpeza ao remover no', () => {
    const ws = makeWorkspace();
    ws.floors[0]?.nodes.push(
      {
        id: 'qa',
        title: 'QA',
        kind: 'agent',
        x: 0,
        y: 0,
        width: 300,
        height: 200,
        provider: null,
        contentRef: null,
        metadata: {},
      },
      {
        id: 'dev',
        title: 'Dev',
        kind: 'agent',
        x: 400,
        y: 0,
        width: 300,
        height: 200,
        provider: null,
        contentRef: null,
        metadata: {},
      },
    );
    useAppStore.setState({
      workspace: ws,
      selectedEdgeId: null,
      edgeTraffic: {},
    });

    expect(useAppStore.getState().addCableEdge('qa', 'qa').ok).toBe(false);
    const created = useAppStore.getState().addCableEdge('qa', 'dev');
    expect(created.ok).toBe(true);
    const edgeId = created.edge?.id ?? '';
    expect(useAppStore.getState().addCableEdge('qa', 'dev').ok).toBe(false);

    useAppStore.getState().toggleCableDirection(edgeId);
    useAppStore.getState().toggleCableManualGate(edgeId);
    const updatedEdge = useAppStore.getState().workspace?.floors[0]?.edges[0];
    expect(updatedEdge?.bidirectional).toBe(true);
    expect(updatedEdge?.manualGate).toBe(true);

    useAppStore.getState().setEdgeTraffic(edgeId, { queued: 2, pulsing: true });
    expect(useAppStore.getState().edgeTraffic[edgeId]?.queued).toBe(2);

    // Removing connected node removes edge, clears selectedEdgeId and edgeTraffic.
    useAppStore.getState().removeCanvasNode('dev');
    expect(useAppStore.getState().workspace?.floors[0]?.edges).toHaveLength(0);
    expect(useAppStore.getState().selectedEdgeId).toBeNull();
    expect(useAppStore.getState().edgeTraffic[edgeId]).toBeUndefined();
  });

  it('reinicia timer em re-pulse e cancela timers antigos ao trocar de Floor', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors.push({
      id: 'floor-b',
      name: 'Floor B',
      kind: 'worktree',
      workdir: '.worktrees/b',
      branch: 'feat/b',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    });
    mockedSave.mockResolvedValue(undefined);
    useAppStore.setState({ workspace: ws, edgeTraffic: {} });

    // Re-pulse resets the 1500ms window and pan/zoom debounce must not cancel pulse timer.
    useAppStore.getState().pulseEdgeTraffic('e1');
    await vi.advanceTimersByTimeAsync(1000);
    useAppStore.getState().setActiveFloorCamera({ x: 10, y: 20, zoom: 1.1 });
    useAppStore.getState().pulseEdgeTraffic('e1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(useAppStore.getState().edgeTraffic['e1']?.pulsing).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    expect(useAppStore.getState().edgeTraffic['e1']?.pulsing).toBe(false);

    // Camera change mid-pulse must still let pulsing finish after 1500ms.
    useAppStore.getState().pulseEdgeTraffic('e1');
    useAppStore.getState().setActiveFloorCamera({ x: 25, y: 30, zoom: 1.2 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(useAppStore.getState().edgeTraffic['e1']?.pulsing).toBe(false);

    // Switching floor clears old timer so it never shuts off a fresh pulse on the new floor.
    useAppStore.getState().pulseEdgeTraffic('e1');
    await vi.advanceTimersByTimeAsync(1000);
    await useAppStore.getState().selectFloor('floor-b');
    useAppStore.getState().pulseEdgeTraffic('e1');
    await vi.advanceTimersByTimeAsync(600);
    expect(useAppStore.getState().edgeTraffic['e1']?.pulsing).toBe(true);
    await vi.advanceTimersByTimeAsync(900);
    expect(useAppStore.getState().edgeTraffic['e1']?.pulsing).toBe(false);
  });

  it('sincroniza edgeTraffic do brokerSnapshot por Floor preservando pulsing e descartando resposta stale', async () => {
    const ws = makeWorkspace();
    ws.floors.push({
      id: 'floor-b',
      name: 'Floor B',
      kind: 'worktree',
      workdir: '.worktrees/b',
      branch: 'feat/b',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    });
    mockedSave.mockResolvedValue(undefined);
    useAppStore.setState({
      workspace: ws,
      edgeTraffic: {
        'edge-a': { queued: 9, pulsing: true },
        'edge-old': { queued: 3, pulsing: false },
      },
    });

    const makeMsg = (
      id: string,
      floorId: string,
      cableId: string,
      ackStatus: brokerClient.AckStatus,
    ): brokerClient.MessageEnvelope => ({
      id,
      floorId,
      from: 'qa',
      to: 'dev',
      cableId,
      type: 'task',
      summary: id,
      artifactPath: `.maestrinho/messages/${id}.md`,
      threadId: 't1',
      hopCount: 1,
      maxHops: 8,
      ackStatus,
      createdAt: '2026-12-23T00:00:00Z',
      updatedAt: '2026-12-23T00:00:00Z',
    });

    mockedGetBrokerSnapshot.mockResolvedValueOnce({
      ipcAddr: '\\\\.\\pipe\\test',
      pausedGlobal: false,
      pausedFloors: [],
      pausedCables: [],
      nodeStatuses: {},
      activeNodes: ['qa', 'dev'],
      messages: [
        makeMsg('m1', 'floor-ground', 'edge-a', 'awaitingApproval'),
        makeMsg('m2', 'floor-ground', 'edge-a', 'queued'),
        makeMsg('m3', 'floor-ground', 'edge-b', 'delivered'),
        makeMsg('m4', 'floor-ground', 'edge-old', 'acked'),
        makeMsg('m5', 'floor-ground', 'edge-old', 'done'),
        makeMsg('m6', 'floor-ground', 'edge-old', 'rejected'),
        makeMsg('m7', 'floor-b', 'edge-other-floor', 'queued'),
      ],
    });

    await useAppStore.getState().refreshBrokerSnapshot();

    expect(useAppStore.getState().edgeTraffic).toEqual({
      'edge-a': { queued: 2, pulsing: true },
      'edge-b': { queued: 1, pulsing: false },
    });

    // When messages move to acked/done/rejected, queued resets and non-pulsing cable clears.
    mockedGetBrokerSnapshot.mockResolvedValueOnce({
      ipcAddr: '\\\\.\\pipe\\test',
      pausedGlobal: false,
      pausedFloors: [],
      pausedCables: [],
      nodeStatuses: {},
      activeNodes: ['qa', 'dev'],
      messages: [
        makeMsg('m1', 'floor-ground', 'edge-a', 'acked'),
        makeMsg('m3', 'floor-ground', 'edge-b', 'done'),
      ],
    });

    await useAppStore.getState().refreshBrokerSnapshot();

    expect(useAppStore.getState().edgeTraffic).toEqual({
      'edge-a': { queued: 0, pulsing: true },
    });

    // Stale snapshot resolved after switching Floor must be ignored.
    const deferred: {
      resolve?: (value: brokerClient.BrokerSnapshot) => void;
    } = {};
    mockedGetBrokerSnapshot.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const inflight = useAppStore.getState().refreshBrokerSnapshot();
    await useAppStore.getState().selectFloor('floor-b');
    deferred.resolve?.({
      ipcAddr: '\\\\.\\pipe\\test',
      pausedGlobal: false,
      pausedFloors: [],
      pausedCables: [],
      nodeStatuses: {},
      activeNodes: [],
      messages: [makeMsg('m-stale', 'floor-ground', 'edge-stale', 'queued')],
    });
    await inflight;

    expect(useAppStore.getState().edgeTraffic).toEqual({});
  });

  it('descarta resposta atrasada ao alternar rapidamente entre projetos e falha silenciosamente no bootstrap fora do Tauri', async () => {
    mockedListProjects.mockRejectedValueOnce(new Error('tauri unavailable'));
    await useAppStore.getState().bootstrapProjects();
    expect(useAppStore.getState().projectsBootstrapped).toBe(true);
    expect(useAppStore.getState().error).toBeNull();

    const wsA: Workspace = {
      ...makeWorkspace(),
      id: 'ws-a',
      name: 'Alpha',
      projectRoot: 'D:\\Projetos\\Alpha',
    };
    const wsB: Workspace = {
      ...makeWorkspace(),
      id: 'ws-b',
      name: 'Beta',
      projectRoot: 'D:\\Projetos\\Beta',
    };
    useAppStore.setState({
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
      activeProjectId: null,
      workspace: null,
    });

    const deferredA: { resolve?: (ws: Workspace) => void } = {};
    mockedOpen
      .mockImplementationOnce(
        () =>
          new Promise<Workspace>((resolve) => {
            deferredA.resolve = resolve;
          }),
      )
      .mockResolvedValueOnce(wsB);
    mockedListFloors.mockResolvedValue([]);
    mockedSetActiveProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-b',
      projects: useAppStore.getState().projects,
    });

    const switchA = useAppStore.getState().selectProject('proj-a');
    const switchB = useAppStore.getState().selectProject('proj-b');
    await switchB;
    deferredA.resolve?.(wsA);
    await switchA;

    expect(useAppStore.getState().workspace?.id).toBe('ws-b');
    expect(useAppStore.getState().activeProjectId).toBe('proj-b');
    expect(mockedSetActiveProject).toHaveBeenCalledTimes(1);
    expect(mockedSetActiveProject).toHaveBeenCalledWith('proj-b');

    // createProject valida e persiste na lista; removeProject do ativo abre o proximo
    mockedOpen.mockResolvedValueOnce(wsA);
    mockedUpsertProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-a',
      projects: useAppStore.getState().projects,
    });
    const created = await useAppStore.getState().createProject({
      name: 'Alpha',
      projectRoot: wsA.projectRoot,
    });
    expect(created).toBe(true);
    expect(useAppStore.getState().activeProjectId).toBe('proj-a');

    mockedRemoveProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-b',
      projects: [
        {
          id: 'proj-b',
          name: 'Beta',
          projectRoot: wsB.projectRoot,
          lastOpenedAt: '2026-12-23T00:01:00Z',
        },
      ],
    });
    mockedOpen.mockResolvedValueOnce(wsB);
    await useAppStore.getState().removeProject('proj-a');
    expect(useAppStore.getState().activeProjectId).toBe('proj-b');
    expect(useAppStore.getState().workspace?.id).toBe('ws-b');
  });

  it('bootstrapProjects e idempotente quando disparado duas vezes em paralelo (StrictMode)', async () => {
    const ws = makeWorkspace();
    const deferredList: {
      resolve?: (reg: projectsClient.ProjectRegistry) => void;
    } = {};
    mockedListProjects.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredList.resolve = resolve;
        }),
    );
    mockedOpen.mockResolvedValueOnce(ws);
    mockedListFloors.mockResolvedValueOnce([]);

    const call1 = useAppStore.getState().bootstrapProjects();
    const call2 = useAppStore.getState().bootstrapProjects();

    deferredList.resolve?.({
      schemaVersion: 1,
      activeProjectId: 'proj-1',
      projects: [
        {
          id: 'proj-1',
          name: ws.name,
          projectRoot: ws.projectRoot,
          lastOpenedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    await Promise.all([call1, call2]);

    expect(mockedListProjects).toHaveBeenCalledTimes(1);
    expect(mockedOpen).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().workspace?.id).toBe(ws.id);
    expect(useAppStore.getState().activeProjectId).toBe('proj-1');
  });

  it('removeProject de projeto inativo nao sobrescreve activeProjectId apos selectProject concorrente', async () => {
    const wsA: Workspace = {
      ...makeWorkspace(),
      id: 'ws-a',
      name: 'Alpha',
      projectRoot: 'D:\\Projetos\\Alpha',
    };
    const wsC: Workspace = {
      ...makeWorkspace(),
      id: 'ws-c',
      name: 'Gamma',
      projectRoot: 'D:\\Projetos\\Gamma',
    };
    const projA = {
      id: 'proj-a',
      name: 'Alpha',
      projectRoot: wsA.projectRoot,
      lastOpenedAt: '2026-12-23T00:00:00Z',
    };
    const projB = {
      id: 'proj-b',
      name: 'Beta',
      projectRoot: 'D:\\Projetos\\Beta',
      lastOpenedAt: '2026-12-23T00:01:00Z',
    };
    const projC = {
      id: 'proj-c',
      name: 'Gamma',
      projectRoot: wsC.projectRoot,
      lastOpenedAt: '2026-12-23T00:02:00Z',
    };

    useAppStore.setState({
      projectsBootstrapped: true,
      projects: [projA, projB, projC],
      activeProjectId: 'proj-a',
      workspace: wsA,
    });

    const deferredRemove: {
      resolve?: (reg: projectsClient.ProjectRegistry) => void;
    } = {};
    mockedRemoveProject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredRemove.resolve = resolve;
        }),
    );
    mockedOpen.mockResolvedValueOnce(wsC);
    mockedListFloors.mockResolvedValueOnce([]);
    mockedSetActiveProject.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: 'proj-c',
      projects: [projA, projB, projC],
    });

    // Inicia remoção de proj-b (inativo) enquanto proj-a está ativo.
    const removePromise = useAppStore.getState().removeProject('proj-b');
    // Antes do remove resolver, usuário troca para proj-c.
    await useAppStore.getState().selectProject('proj-c');
    expect(useAppStore.getState().activeProjectId).toBe('proj-c');

    // Backend responde com activeProjectId antigo ('proj-a').
    deferredRemove.resolve?.({
      schemaVersion: 1,
      activeProjectId: 'proj-a',
      projects: [projA, projC],
    });
    await removePromise;

    expect(useAppStore.getState().activeProjectId).toBe('proj-c');
    expect(useAppStore.getState().workspace?.id).toBe('ws-c');
    expect(useAppStore.getState().projects.map((p) => p.id)).toEqual([
      'proj-a',
      'proj-c',
    ]);
  });

  it('renomeia no do Floor ativo com validacao e save debounced', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors[0]?.nodes.push({
      id: 'n1',
      title: 'agy 1',
      kind: 'agent',
      x: 10,
      y: 20,
      width: 400,
      height: 300,
      provider: null,
      contentRef: null,
      metadata: {},
    });
    mockedSave.mockResolvedValue(undefined);

    // Sem workspace aberto
    expect(useAppStore.getState().renameCanvasNode('n1', 'Dev').ok).toBe(false);

    useAppStore.setState({ workspace: ws });

    // Rejeições de validação não alteram estado nem agendam save
    expect(useAppStore.getState().renameCanvasNode('n1', '   ').ok).toBe(false);
    expect(useAppStore.getState().renameCanvasNode('n1', 'Dev\u00001').ok).toBe(
      false,
    );
    expect(useAppStore.getState().renameCanvasNode('n1', 'Dev\nQA').ok).toBe(
      false,
    );
    expect(
      useAppStore.getState().renameCanvasNode('n1', 'x'.repeat(81)).ok,
    ).toBe(false);
    expect(
      useAppStore.getState().renameCanvasNode('nao-existe', 'QA').ok,
    ).toBe(false);
    expect(useAppStore.getState().workspace?.floors[0]?.nodes[0]?.title).toBe(
      'agy 1',
    );
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).not.toHaveBeenCalled();

    // Mesmo título (após trim) é no-op sem agendar save
    expect(useAppStore.getState().renameCanvasNode('n1', '  agy 1  ').ok).toBe(
      true,
    );
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).not.toHaveBeenCalled();

    // Renomeação válida com acentos e espaço
    const result = useAppStore
      .getState()
      .renameCanvasNode('n1', '  Revisor Técnico  ');
    expect(result).toEqual({ ok: true });
    expect(useAppStore.getState().workspace?.floors[0]?.nodes[0]?.title).toBe(
      'Revisor Técnico',
    );
    expect(mockedSave).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(1);
    expect(mockedSave).toHaveBeenCalledWith(
      ws.projectRoot,
      expect.objectContaining({
        floors: [
          expect.objectContaining({
            nodes: [expect.objectContaining({ id: 'n1', title: 'Revisor Técnico' })],
          }),
        ],
      }),
    );
  });

  it('atualiza roleId do no com validacao e persistencia debounced', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors[0]!.nodes = [
      {
        id: 'n1',
        title: 'QA',
        kind: 'agent',
        x: 0,
        y: 0,
        width: 480,
        height: 320,
        provider: null,
        contentRef: null,
        metadata: {},
      },
    ];
    useAppStore.setState({ workspace: ws });
    mockedSave.mockResolvedValue(undefined);

    expect(useAppStore.getState().updateCanvasNodeRole('n1', '../evil').ok).toBe(false);
    expect(useAppStore.getState().updateCanvasNodeRole('n1', 'QA').ok).toBe(false);
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).not.toHaveBeenCalled();

    expect(useAppStore.getState().updateCanvasNodeRole('n1', 'qa-senior')).toEqual({
      ok: true,
    });
    expect(useAppStore.getState().workspace?.floors[0]?.nodes[0]?.roleId).toBe(
      'qa-senior',
    );
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(1);

    expect(useAppStore.getState().updateCanvasNodeRole('n1', null)).toEqual({
      ok: true,
    });
    expect(useAppStore.getState().workspace?.floors[0]?.nodes[0]?.roleId).toBeNull();
  });

  it('gerencia Bands: criar, mover nos juntos, exclusividade, fit, colapsar e limpar ao remover no', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors[0]!.nodes = [
      {
        id: 'n1',
        title: 'Dev',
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
        id: 'n2',
        title: 'QA',
        kind: 'agent',
        x: 450,
        y: 120,
        width: 300,
        height: 200,
        provider: null,
        contentRef: null,
        metadata: {},
      },
      {
        id: 'n3',
        title: 'Solto',
        kind: 'note',
        x: 900,
        y: 400,
        width: 200,
        height: 150,
        provider: null,
        contentRef: null,
        metadata: {},
      },
    ];
    useAppStore.setState({ workspace: ws });
    mockedSave.mockResolvedValue(undefined);

    const added1 = useAppStore.getState().addBand({
      id: 'b1',
      title: 'Squad Core',
      color: 'emerald',
      x: 50,
      y: 50,
      width: 750,
      height: 360,
      collapsed: false,
      nodeIds: ['n1', 'n-inexistente', 'n1'],
    });
    expect(added1.ok).toBe(true);
    expect(added1.band?.nodeIds).toEqual(['n1']);

    // Adicionar segundo band com n1 deve mover n1 para b2 (exclusividade)
    const added2 = useAppStore.getState().addBand({
      id: 'b2',
      title: 'Squad QA',
      color: 'sky',
      x: 400,
      y: 60,
      width: 400,
      height: 340,
      collapsed: false,
      nodeIds: ['n1', 'n2'],
    });
    expect(added2.ok).toBe(true);
    expect(useAppStore.getState().workspace?.floors[0]?.bands?.[0]?.nodeIds).toEqual([]);
    expect(useAppStore.getState().workspace?.floors[0]?.bands?.[1]?.nodeIds).toEqual([
      'n1',
      'n2',
    ]);

    // Voltar n1 para b1 via assignNodeToBand
    useAppStore.getState().assignNodeToBand('b1', 'n1');
    expect(useAppStore.getState().workspace?.floors[0]?.bands?.[0]?.nodeIds).toEqual(['n1']);
    expect(useAppStore.getState().workspace?.floors[0]?.bands?.[1]?.nodeIds).toEqual(['n2']);

    // moveBand move o Band E todos os nos membros atomicamente (n2 e n3 nao mexem)
    useAppStore.getState().moveBand('b1', 150, 100);
    const afterMove = useAppStore.getState().workspace!.floors[0]!;
    expect(afterMove.bands?.[0]).toMatchObject({ id: 'b1', x: 150, y: 100 });
    expect(afterMove.nodes.find((n) => n.id === 'n1')).toMatchObject({ x: 200, y: 170 });
    expect(afterMove.nodes.find((n) => n.id === 'n2')).toMatchObject({ x: 450, y: 120 });
    expect(afterMove.nodes.find((n) => n.id === 'n3')).toMatchObject({ x: 900, y: 400 });

    // renameBand, setBandColor, resizeBand, toggleBandCollapsed, fitBandToNodes
    expect(useAppStore.getState().renameBand('b1', '   ').ok).toBe(false);
    expect(useAppStore.getState().renameBand('b1', 'Backend').ok).toBe(true);
    expect(useAppStore.getState().setBandColor('b1', 'red;evil').ok).toBe(false);
    expect(useAppStore.getState().setBandColor('b1', 'amber').ok).toBe(true);
    useAppStore.getState().resizeBand('b1', 100, 80);
    useAppStore.getState().toggleBandCollapsed('b1');
    let b1 = useAppStore.getState().workspace!.floors[0]!.bands![0]!;
    expect(b1.title).toBe('Backend');
    expect(b1.color).toBe('amber');
    expect(b1.width).toBe(220);
    expect(b1.height).toBe(140);
    expect(b1.collapsed).toBe(true);
    expect(b1.nodeIds).toEqual(['n1']);

    useAppStore.getState().fitBandToNodes('b1');
    b1 = useAppStore.getState().workspace!.floors[0]!.bands![0]!;
    expect(b1).toMatchObject({ x: 168, y: 114, width: 364, height: 288 });

    // removeCanvasNode limpa nodeIds dos Bands
    useAppStore.getState().removeCanvasNode('n1');
    expect(useAppStore.getState().workspace?.floors[0]?.bands?.[0]?.nodeIds).toEqual([]);

    // removeBand preserva nos do canvas
    useAppStore.getState().removeBand('b2');
    const afterRemoveBand = useAppStore.getState().workspace!.floors[0]!;
    expect(afterRemoveBand.bands?.map((b) => b.id)).toEqual(['b1']);
    expect(afterRemoveBand.nodes.map((n) => n.id)).toEqual(['n2', 'n3']);

    // Regressao: ID com whitespace ao redor de ID existente ('  b1  ') nao pode gerar duplicata
    const dupTrimmed = useAppStore.getState().addBand({
      id: '  b1  ',
      title: 'Duplicado Com Espaco',
      color: 'violet',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      collapsed: false,
      nodeIds: [],
    });
    expect(dupTrimmed.ok).toBe(true);
    expect(dupTrimmed.band?.id).not.toBe('b1');
    const ids = useAppStore.getState().workspace!.floors[0]!.bands!.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);

    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(1);
  });

  it('completeFloorLanding descarta atualizacao se o projeto mudar durante await (removedFloor false e true)', async () => {
    const wsA = makeWorkspace();
    wsA.floors.push({
      id: 'floor-feat',
      name: 'Feat',
      kind: 'worktree',
      workdir: '.worktrees/feat',
      branch: 'feat/a',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    });
    const wsB: Workspace = {
      ...makeWorkspace(),
      id: 'ws-b',
      name: 'Beta',
      projectRoot: 'D:\\Projetos\\Beta',
    };
    const wtB: floorsClient.WorktreeInfo = {
      path: 'D:/Projetos/Beta',
      head: 'bbb',
      branch: 'main',
      detached: false,
      bare: false,
      locked: false,
      lockReason: null,
      prunable: false,
      prunableReason: null,
      isMain: true,
    };

    // Caso 1: removedFloor === false
    useAppStore.setState({ workspace: wsA, worktrees: [], pendingLandFloorId: 'floor-feat' });
    let resolveListA!: (value: floorsClient.WorktreeInfo[]) => void;
    mockedListFloors.mockImplementationOnce(
      () =>
        new Promise<floorsClient.WorktreeInfo[]>((resolve) => {
          resolveListA = resolve;
        }),
    );

    const landingNoRemove = useAppStore
      .getState()
      .completeFloorLanding('floor-feat', false);
    useAppStore.setState({ workspace: wsB, worktrees: [wtB], pendingLandFloorId: 'floor-other' });
    resolveListA([]);
    await landingNoRemove;

    expect(useAppStore.getState().workspace?.id).toBe('ws-b');
    expect(useAppStore.getState().worktrees).toEqual([wtB]);
    expect(useAppStore.getState().pendingLandFloorId).toBe('floor-other');

    // Caso 2: removedFloor === true (troca durante saveWorkspace)
    useAppStore.setState({ workspace: wsA, worktrees: [], pendingLandFloorId: 'floor-feat', error: null });
    let resolveSaveA!: () => void;
    mockedSave.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSaveA = resolve;
        }),
    );

    const landingRemove = useAppStore
      .getState()
      .completeFloorLanding('floor-feat', true);
    useAppStore.setState({ workspace: wsB, worktrees: [wtB], pendingLandFloorId: 'floor-other', error: null });
    resolveSaveA();
    await landingRemove;

    expect(useAppStore.getState().workspace?.id).toBe('ws-b');
    expect(useAppStore.getState().worktrees).toEqual([wtB]);
    expect(useAppStore.getState().pendingLandFloorId).toBe('floor-other');
    expect(useAppStore.getState().error).toBeNull();
  });

  it('persiste metadata de sessao, limpa scrollback ao remover no/floor e limpa orfaos ao abrir projeto', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors[0]!.nodes = [
      {
        id: 'n-ground-1',
        title: 'Agent 1',
        kind: 'agent',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        provider: null,
        contentRef: null,
        metadata: { providerId: 'agy' },
      },
    ];
    ws.floors.push({
      id: 'floor-feat',
      name: 'Feat',
      kind: 'worktree',
      workdir: '.worktrees/feat',
      branch: 'feat/x',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [
        {
          id: 'n-feat-1',
          title: 'Feat Agent 1',
          kind: 'agent',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          provider: null,
          contentRef: null,
          metadata: {},
        },
        {
          id: 'n-feat-2',
          title: 'Feat Shell',
          kind: 'terminal',
          x: 100,
          y: 0,
          width: 400,
          height: 300,
          provider: null,
          contentRef: null,
          metadata: {},
        },
      ],
      edges: [],
    });

    mockedOpen.mockResolvedValueOnce(ws);
    mockedListFloors.mockResolvedValueOnce([]);
    mockedRemoveFloor.mockResolvedValueOnce({ details: [] });
    mockedSave.mockResolvedValue(undefined);

    await useAppStore.getState().openProjectByPath(ws.projectRoot);
    expect(mockedCleanupOrphans).toHaveBeenCalledWith(ws.projectRoot, [
      'n-ground-1',
      'n-feat-1',
      'n-feat-2',
    ]);

    // updateCanvasNodeMetadata adds key and removes key with null (persists immediately for providerSessionId)
    useAppStore.getState().updateCanvasNodeMetadata('n-ground-1', {
      providerSessionId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(
      useAppStore.getState().workspace?.floors[0]?.nodes[0]?.metadata,
    ).toEqual({
      providerId: 'agy',
      providerSessionId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(mockedSave).toHaveBeenCalledTimes(1);

    useAppStore.getState().updateCanvasNodeMetadata('n-ground-1', {
      providerSessionId: null,
    });
    expect(
      useAppStore.getState().workspace?.floors[0]?.nodes[0]?.metadata,
    ).toEqual({
      providerId: 'agy',
    });
    expect(mockedSave).toHaveBeenCalledTimes(2);

    // Regressao: ignora chaves de prototype pollution e nao trata propriedade herdada (toString) como propria
    const maliciousPatch = JSON.parse(
      '{"__proto__":"evil","constructor":"evil","prototype":"evil","toString":null}',
    ) as Record<string, string | null>;
    useAppStore.getState().updateCanvasNodeMetadata('n-ground-1', maliciousPatch);
    const afterMalicious =
      useAppStore.getState().workspace?.floors[0]?.nodes[0]?.metadata ?? {};
    expect(afterMalicious).toEqual({ providerId: 'agy' });
    expect(Object.prototype.hasOwnProperty.call(afterMalicious, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(afterMalicious, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(afterMalicious, 'prototype')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(afterMalicious, 'toString')).toBe(false);
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(2);

    // removeCanvasNode clears scrollback
    useAppStore.getState().removeCanvasNode('n-ground-1');
    expect(mockedClearScrollback).toHaveBeenCalledWith(
      ws.projectRoot,
      'n-ground-1',
    );

    // confirmRemoveFloor clears scrollback for every node in removed floor
    mockedClearScrollback.mockClear();
    const removed = await useAppStore
      .getState()
      .confirmRemoveFloor('floor-feat', false);
    expect(removed).toBe(true);
    expect(mockedClearScrollback).toHaveBeenCalledWith(
      ws.projectRoot,
      'n-feat-1',
    );
    expect(mockedClearScrollback).toHaveBeenCalledWith(
      ws.projectRoot,
      'n-feat-2',
    );
  });

  it('completeFloorLanding limpa scrollback dos nos removidos apenas quando removedFloor === true', async () => {
    const ws = makeWorkspace();
    ws.floors.push({
      id: 'floor-land',
      name: 'Land',
      kind: 'worktree',
      workdir: '.worktrees/land',
      branch: 'feat/land',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [
        {
          id: 'n-land-1',
          title: 'Land Agent',
          kind: 'agent',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          provider: null,
          contentRef: null,
          metadata: {},
        },
        {
          id: 'n-land-2',
          title: 'Land Shell',
          kind: 'terminal',
          x: 100,
          y: 0,
          width: 400,
          height: 300,
          provider: null,
          contentRef: null,
          metadata: {},
        },
      ],
      edges: [],
    });

    mockedListFloors.mockResolvedValue([]);
    mockedSave.mockResolvedValue(undefined);
    useAppStore.setState({
      workspace: ws,
      worktrees: [],
      pendingLandFloorId: 'floor-land',
    });

    await useAppStore.getState().completeFloorLanding('floor-land', false);
    expect(mockedClearScrollback).not.toHaveBeenCalled();

    await useAppStore.getState().completeFloorLanding('floor-land', true);
    expect(mockedClearScrollback).toHaveBeenCalledTimes(2);
    expect(mockedClearScrollback).toHaveBeenCalledWith(
      ws.projectRoot,
      'n-land-1',
    );
    expect(mockedClearScrollback).toHaveBeenCalledWith(
      ws.projectRoot,
      'n-land-2',
    );
  });

  it('persiste imediatamente ao mudar providerSessionId ou immediate:true, limpa duplicatas e flushPendingWorkspaceSave preserva isolamento de projetos', async () => {
    vi.useFakeTimers();
    const ws = makeWorkspace();
    ws.floors[0]!.nodes = [
      {
        id: 'n-1',
        title: 'Dev 1',
        kind: 'agent',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        provider: null,
        contentRef: null,
        metadata: { providerId: 'agy', providerSessionId: 'sess-shared' },
      },
      {
        id: 'n-2',
        title: 'Dev 2',
        kind: 'agent',
        x: 420,
        y: 0,
        width: 400,
        height: 300,
        provider: null,
        contentRef: null,
        metadata: { providerId: 'agy' },
      },
    ];
    mockedSave.mockResolvedValue(undefined);
    useAppStore.setState({ workspace: ws });

    // Non-session metadata change stays debounced unless immediate:true.
    useAppStore.getState().updateCanvasNodeMetadata('n-1', { customTag: 'a' });
    expect(mockedSave).not.toHaveBeenCalled();

    // Binding providerSessionId on n-2 cancels debounce, deduplicates n-1, and saves immediately.
    useAppStore.getState().updateCanvasNodeMetadata('n-2', {
      providerSessionId: 'sess-shared',
    });
    expect(mockedSave).toHaveBeenCalledTimes(1);
    const savedWs = mockedSave.mock.calls[0]?.[1];
    expect(savedWs?.floors[0]?.nodes[0]?.metadata.providerSessionId).toBeUndefined();
    expect(savedWs?.floors[0]?.nodes[1]?.metadata.providerSessionId).toBe(
      'sess-shared',
    );

    // Advancing debounce does not trigger a duplicate save.
    await vi.advanceTimersByTimeAsync(WORKSPACE_SAVE_DEBOUNCE_MS);
    expect(mockedSave).toHaveBeenCalledTimes(1);

    // Explicit immediate:true persists non-session metadata immediately.
    useAppStore
      .getState()
      .updateCanvasNodeMetadata('n-1', { customTag: 'b' }, { immediate: true });
    expect(mockedSave).toHaveBeenCalledTimes(2);

    // Debounced camera/node change is flushed synchronously on flushPendingWorkspaceSave().
    useAppStore.getState().moveCanvasNode('n-1', 120, 80);
    expect(mockedSave).toHaveBeenCalledTimes(2);
    await flushPendingWorkspaceSave();
    expect(mockedSave).toHaveBeenCalledTimes(3);
    expect(mockedSave.mock.calls[2]?.[1].floors[0]?.nodes[0]?.x).toBe(120);

    // Second flush is a no-op.
    await flushPendingWorkspaceSave();
    expect(mockedSave).toHaveBeenCalledTimes(3);

    // If workspace switched before flush, pending save is NOT written to the other project.
    useAppStore.getState().moveCanvasNode('n-1', 200, 90);
    const otherWs = {
      ...makeWorkspace(),
      id: 'ws-other',
      projectRoot: 'D:\\Projetos\\Outro',
    };
    useAppStore.setState({ workspace: otherWs });
    await flushPendingWorkspaceSave();
    expect(mockedSave).toHaveBeenCalledTimes(3);
  });
});
