import { create } from 'zustand';
import {
  buildBandId,
  clampBandSize,
  computeBandBoundsFromNodes,
  getFloorBands,
  isValidBandColor,
  validateBandTitle,
} from '../lib/bandHelpers';
import {
  approveBrokerMessage,
  getBrokerSnapshot,
  rejectBrokerMessage,
  type BrokerSnapshot,
} from '../lib/brokerClient';
import {
  buildCableEdgeId,
  validateCableConnection,
  type EdgeTraffic,
} from '../lib/cableGraph';
import { clampNodeSize } from '../lib/canvasMath';
import { validateNodeTitle } from '../lib/canvasNodeHelpers';
import {
  buildFloorId,
  buildWorktreeRelativePath,
  formatErrorMessage,
  GROUND_FLOOR_ID,
} from '../lib/floorHelpers';
import {
  createFloor,
  listFloors,
  removeFloor,
  type WorktreeInfo,
} from '../lib/floorsClient';
import {
  listProjects,
  removeProject as removeProjectClient,
  setActiveProject as setActiveProjectClient,
  upsertProject as upsertProjectClient,
  validateProjectName,
  type ProjectEntry,
} from '../lib/projectsClient';
import { validateRoleId } from '../lib/rolesClient';
import {
  cleanupOrphanSessions,
  clearSessionScrollback,
} from '../lib/sessionsClient';
import {
  openWorkspace,
  pickProjectRoot,
  saveWorkspace,
} from '../lib/workspaceClient';
import {
  checkProviderStatus,
  listProviders,
  type ProviderInfo,
} from '../lib/providersClient';
import { terminalSessions } from '../lib/terminalSessions';
import {
  createDefaultCamera,
  type Band,
  type CableEdge,
  type CameraState,
  type CanvasNode,
  type Floor,
  type Workspace,
} from '../types/workspace';

export const WORKSPACE_SAVE_DEBOUNCE_MS = 400;

export interface CreateFloorParams {
  name: string;
  branch: string;
  baseRef?: string;
  copyEnv: boolean;
}

export interface CreateProjectParams {
  name: string;
  projectRoot: string;
}

export interface UpdateNodeMetadataOptions {
  immediate?: boolean;
}

interface PendingSaveTarget {
  workspaceId: string;
  projectRoot: string;
}

let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSaveTarget: PendingSaveTarget | null = null;
let projectSwitchSeq = 0;
let bootstrapInFlight: Promise<void> | null = null;
const edgePulseTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearEdgePulseTimer(edgeId: string): void {
  const timer = edgePulseTimers.get(edgeId);
  if (timer !== undefined) {
    clearTimeout(timer);
    edgePulseTimers.delete(edgeId);
  }
}

export function clearAllEdgePulseTimers(): void {
  for (const timer of edgePulseTimers.values()) {
    clearTimeout(timer);
  }
  edgePulseTimers.clear();
}

export function cancelPendingWorkspaceSave(): void {
  if (pendingSaveTimer !== null) {
    clearTimeout(pendingSaveTimer);
    pendingSaveTimer = null;
  }
  pendingSaveTarget = null;
}

function persistWorkspaceForTarget(
  get: () => AppState,
  target: PendingSaveTarget,
  workspace: Workspace,
): Promise<void> {
  if (
    workspace.id !== target.workspaceId ||
    workspace.projectRoot !== target.projectRoot
  ) {
    return Promise.resolve();
  }
  return saveWorkspace(workspace.projectRoot, workspace).catch(
    (err: unknown) => {
      const latest = get().workspace;
      if (latest && latest.id === target.workspaceId) {
        useAppStore.setState({ error: formatErrorMessage(err) });
      }
    },
  );
}

export function flushPendingWorkspaceSave(): Promise<void> {
  if (pendingSaveTimer === null || !pendingSaveTarget) {
    return Promise.resolve();
  }
  const scheduled = pendingSaveTarget;
  clearTimeout(pendingSaveTimer);
  pendingSaveTimer = null;
  pendingSaveTarget = null;

  const current = useAppStore.getState().workspace;
  if (
    !current ||
    current.id !== scheduled.workspaceId ||
    current.projectRoot !== scheduled.projectRoot
  ) {
    return Promise.resolve();
  }

  return persistWorkspaceForTarget(useAppStore.getState, scheduled, current);
}

interface AppState {
  appName: string;
  isReady: boolean;
  projects: ProjectEntry[];
  activeProjectId: string | null;
  projectsBootstrapped: boolean;
  createProjectOpen: boolean;
  workspace: Workspace | null;
  worktrees: WorktreeInfo[];
  isBusy: boolean;
  error: string | null;
  createFloorOpen: boolean;
  pendingRemoveFloorId: string | null;
  pendingLandFloorId: string | null;
  liftedNodeId: string | null;
  dockedNodeId: string | null;
  focusedNodeId: string | null;
  selectedEdgeId: string | null;
  edgeTraffic: Record<string, EdgeTraffic>;
  brokerSnapshot: BrokerSnapshot | null;
  providers: ProviderInfo[];
  providersLoading: boolean;

  setReady: (ready: boolean) => void;
  clearError: () => void;
  setCreateProjectOpen: (open: boolean) => void;
  setCreateFloorOpen: (open: boolean) => void;
  requestRemoveFloor: (floorId: string | null) => void;
  requestLandFloor: (floorId: string | null) => void;

  bootstrapProjects: () => Promise<void>;
  createProject: (params: CreateProjectParams) => Promise<boolean>;
  selectProject: (projectId: string) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
  openProject: () => Promise<void>;
  openProjectByPath: (projectRoot: string, name?: string) => Promise<void>;
  refreshWorktrees: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshProviderStatus: (providerId: string) => Promise<void>;
  refreshAgyStatus: () => Promise<void>;
  selectFloor: (floorId: string) => Promise<void>;
  updateFloorCamera: (floorId: string, camera: CameraState) => void;
  setActiveFloorCamera: (camera: CameraState) => void;
  addCanvasNode: (node: CanvasNode) => void;
  renameCanvasNode: (
    nodeId: string,
    title: string,
  ) => { ok: boolean; error?: string };
  updateCanvasNodeRole: (
    nodeId: string,
    roleId: string | null,
  ) => { ok: boolean; error?: string };
  updateCanvasNodeMetadata: (
    nodeId: string,
    patch: Record<string, string | null>,
    options?: UpdateNodeMetadataOptions,
  ) => void;
  moveCanvasNode: (nodeId: string, x: number, y: number) => void;
  resizeCanvasNode: (nodeId: string, width: number, height: number) => void;
  removeCanvasNode: (nodeId: string) => void;
  addBand: (band: Band) => { ok: boolean; error?: string; band?: Band };
  renameBand: (
    bandId: string,
    title: string,
  ) => { ok: boolean; error?: string };
  setBandColor: (
    bandId: string,
    color: string,
  ) => { ok: boolean; error?: string };
  moveBand: (bandId: string, x: number, y: number) => void;
  resizeBand: (bandId: string, width: number, height: number) => void;
  toggleBandCollapsed: (bandId: string) => void;
  fitBandToNodes: (bandId: string) => void;
  assignNodeToBand: (bandId: string, nodeId: string) => void;
  removeNodeFromBand: (bandId: string, nodeId: string) => void;
  removeBand: (bandId: string) => void;
  addCableEdge: (
    sourceNodeId: string,
    targetNodeId: string,
    options?: Partial<Pick<CableEdge, 'kind' | 'label' | 'bidirectional' | 'manualGate'>>,
  ) => { ok: boolean; error?: string; edge?: CableEdge };
  removeCableEdge: (edgeId: string) => void;
  toggleCableDirection: (edgeId: string) => void;
  toggleCableManualGate: (edgeId: string) => void;
  setSelectedEdge: (edgeId: string | null) => void;
  setEdgeTraffic: (edgeId: string, traffic: EdgeTraffic) => void;
  pulseEdgeTraffic: (edgeId: string) => void;
  setLiftedNode: (nodeId: string | null) => void;
  setDockedNode: (nodeId: string | null) => void;
  setFocusedNode: (nodeId: string | null) => void;
  toggleLiftNode: (nodeId: string) => void;
  refreshBrokerSnapshot: () => Promise<void>;
  approveGatedMessage: (messageId: string) => Promise<void>;
  rejectGatedMessage: (messageId: string) => Promise<void>;
  createNewFloor: (params: CreateFloorParams) => Promise<boolean>;
  confirmRemoveFloor: (floorId: string, force: boolean) => Promise<boolean>;
  completeFloorLanding: (
    floorId: string,
    removedFloor: boolean,
  ) => Promise<void>;
}

async function safeListWorktrees(projectRoot: string): Promise<WorktreeInfo[]> {
  try {
    return await listFloors(projectRoot);
  } catch {
    // Non-Git project folders still open cleanly; Floor operations surface Git errors explicitly.
    return [];
  }
}

function scheduleDebouncedSave(get: () => AppState, target: PendingSaveTarget): void {
  cancelPendingWorkspaceSave();
  pendingSaveTarget = target;
  pendingSaveTimer = setTimeout(() => {
    const scheduled = pendingSaveTarget;
    pendingSaveTimer = null;
    pendingSaveTarget = null;
    if (!scheduled) {
      return;
    }

    const current = get().workspace;
    // Never flush a debounced write onto a different workspace after switching projects.
    if (!current) {
      return;
    }

    void persistWorkspaceForTarget(get, scheduled, current);
  }, WORKSPACE_SAVE_DEBOUNCE_MS);
}

function mapActiveFloor(
  workspace: Workspace,
  updater: (floor: Floor) => Floor,
): Workspace {
  const floors = workspace.floors.map((floor) =>
    floor.id === workspace.activeFloorId ? updater(floor) : floor,
  );
  return {
    ...workspace,
    floors,
    updatedAt: new Date().toISOString(),
  };
}

export const useAppStore = create<AppState>((set, get) => {
  const openProjectInternal = async (
    projectRoot: string,
    name?: string,
  ): Promise<{ ok: boolean; seq: number; workspace?: Workspace }> => {
    cancelPendingWorkspaceSave();
    const seq = ++projectSwitchSeq;
    const previous = get().workspace;
    set({ isBusy: true, error: null });
    try {
      const workspace = await openWorkspace(projectRoot, name);
      if (seq !== projectSwitchSeq) {
        return { ok: false, seq };
      }
      if (previous && previous.id !== workspace.id) {
        terminalSessions.destroyAll();
      }
      clearAllEdgePulseTimers();
      const worktrees = await safeListWorktrees(workspace.projectRoot);
      if (seq !== projectSwitchSeq) {
        return { ok: false, seq };
      }
      set({
        workspace,
        worktrees,
        isBusy: false,
        createFloorOpen: false,
        pendingRemoveFloorId: null,
        pendingLandFloorId: null,
        liftedNodeId: null,
        dockedNodeId: null,
        focusedNodeId: null,
        selectedEdgeId: null,
        edgeTraffic: {},
        brokerSnapshot: null,
      });
      void get().refreshProviders();
      const allNodeIds = workspace.floors.flatMap((floor) =>
        floor.nodes.map((node) => node.id),
      );
      void cleanupOrphanSessions(workspace.projectRoot, allNodeIds).catch(
        () => undefined,
      );
      return { ok: true, seq, workspace };
    } catch (err) {
      if (seq === projectSwitchSeq) {
        set({ isBusy: false, error: formatErrorMessage(err) });
      }
      return { ok: false, seq };
    }
  };

  return {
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
    pendingLandFloorId: null,
    liftedNodeId: null,
    dockedNodeId: null,
    focusedNodeId: null,
    selectedEdgeId: null,
    edgeTraffic: {},
    brokerSnapshot: null,
    providers: [],
    providersLoading: false,

    setReady: (ready) => set({ isReady: ready }),
    clearError: () => set({ error: null }),
    setCreateProjectOpen: (open) =>
      set({ createProjectOpen: open, error: null }),
    setCreateFloorOpen: (open) => set({ createFloorOpen: open, error: null }),
    requestRemoveFloor: (floorId) =>
      set({ pendingRemoveFloorId: floorId, error: null }),
    requestLandFloor: (floorId) =>
      set({ pendingLandFloorId: floorId, error: null }),

    bootstrapProjects: async () => {
      if (bootstrapInFlight) {
        return bootstrapInFlight;
      }
      if (get().projectsBootstrapped) {
        return;
      }
      if (get().workspace !== null) {
        set({ projectsBootstrapped: true });
        return;
      }

      set({ projectsBootstrapped: true });
      const bootstrapSeq = projectSwitchSeq;

      const task = (async () => {
        try {
          const registry = await listProjects();
          if (get().workspace !== null || bootstrapSeq !== projectSwitchSeq) {
            set((state) => ({
              projects: registry.projects,
              activeProjectId: state.activeProjectId ?? registry.activeProjectId,
            }));
            return;
          }

          const initial =
            registry.projects.find((p) => p.id === registry.activeProjectId) ??
            registry.projects[0] ??
            null;

          set({
            projects: registry.projects,
            activeProjectId: initial ? initial.id : registry.activeProjectId,
          });

          if (initial) {
            await openProjectInternal(initial.projectRoot, initial.name);
          }
        } catch {
          // Outside Tauri (standalone browser/tests) or when registry is unavailable, fail quietly without blocking startup.
        }
      })().finally(() => {
        bootstrapInFlight = null;
      });

      bootstrapInFlight = task;
      return task;
    },

    createProject: async ({ name, projectRoot }) => {
      const nameError = validateProjectName(name);
      if (nameError) {
        set({ error: nameError });
        return false;
      }
      const trimmedRoot = projectRoot.trim();
      if (!trimmedRoot) {
        set({ error: 'Selecione o diretório do projeto.' });
        return false;
      }

      cancelPendingWorkspaceSave();
      const seq = ++projectSwitchSeq;
      const previous = get().workspace;
      set({ isBusy: true, error: null });

      try {
        const workspace = await openWorkspace(trimmedRoot, name.trim());
        if (seq !== projectSwitchSeq) {
          return false;
        }
        const registry = await upsertProjectClient(
          workspace.projectRoot,
          workspace.name,
        );
        if (seq !== projectSwitchSeq) {
          return false;
        }
        if (previous && previous.id !== workspace.id) {
          terminalSessions.destroyAll();
        }
        clearAllEdgePulseTimers();
        const worktrees = await safeListWorktrees(workspace.projectRoot);
        if (seq !== projectSwitchSeq) {
          return false;
        }

        set({
          projects: registry.projects,
          activeProjectId: registry.activeProjectId,
          projectsBootstrapped: true,
          createProjectOpen: false,
          workspace,
          worktrees,
          isBusy: false,
          createFloorOpen: false,
          pendingRemoveFloorId: null,
          pendingLandFloorId: null,
          liftedNodeId: null,
          dockedNodeId: null,
          focusedNodeId: null,
          selectedEdgeId: null,
          edgeTraffic: {},
          brokerSnapshot: null,
        });
        void get().refreshProviders();
        return true;
      } catch (err) {
        if (seq === projectSwitchSeq) {
          set({ isBusy: false, error: formatErrorMessage(err) });
        }
        return false;
      }
    },

    selectProject: async (projectId) => {
      const entry = get().projects.find((p) => p.id === projectId);
      if (!entry) {
        return;
      }
      if (get().activeProjectId === entry.id && get().workspace !== null) {
        return;
      }

      const result = await openProjectInternal(entry.projectRoot, entry.name);
      if (result.seq !== projectSwitchSeq) {
        return;
      }
      if (!result.ok) {
        return;
      }

      set({ activeProjectId: entry.id });
      try {
        const registry = await setActiveProjectClient(entry.id);
        if (result.seq === projectSwitchSeq) {
          set({
            projects: registry.projects,
            activeProjectId: registry.activeProjectId,
          });
        }
      } catch {
        // Keep the opened workspace active even if updating lastOpenedAt fails.
      }
    },

    removeProject: async (projectId) => {
      const wasActive = get().activeProjectId === projectId;
      const seq = wasActive ? ++projectSwitchSeq : projectSwitchSeq;

      try {
        const registry = await removeProjectClient(projectId);
        if (!wasActive) {
          set((state) => {
            if (seq !== projectSwitchSeq) {
              const currentStillExists =
                state.activeProjectId !== null &&
                registry.projects.some((p) => p.id === state.activeProjectId);
              return {
                projects: registry.projects,
                activeProjectId: currentStillExists
                  ? state.activeProjectId
                  : registry.activeProjectId,
              };
            }
            return {
              projects: registry.projects,
              activeProjectId: registry.activeProjectId,
            };
          });
          return;
        }
        if (seq !== projectSwitchSeq) {
          set((state) => {
            const currentStillExists =
              state.activeProjectId !== null &&
              registry.projects.some((p) => p.id === state.activeProjectId);
            return {
              projects: registry.projects,
              activeProjectId: currentStillExists
                ? state.activeProjectId
                : registry.activeProjectId,
            };
          });
          return;
        }

        cancelPendingWorkspaceSave();
        terminalSessions.destroyAll();
        clearAllEdgePulseTimers();
        set({
          projects: registry.projects,
          activeProjectId: registry.activeProjectId,
          workspace: null,
          worktrees: [],
          isBusy: false,
          error: null,
          createFloorOpen: false,
          pendingRemoveFloorId: null,
          pendingLandFloorId: null,
          liftedNodeId: null,
          dockedNodeId: null,
          focusedNodeId: null,
          selectedEdgeId: null,
          edgeTraffic: {},
          brokerSnapshot: null,
        });

        const next =
          registry.projects.find((p) => p.id === registry.activeProjectId) ??
          registry.projects[0] ??
          null;
        if (next) {
          set({ activeProjectId: next.id });
          await openProjectInternal(next.projectRoot, next.name);
        }
      } catch (err) {
        if (!wasActive || seq === projectSwitchSeq) {
          set({ error: formatErrorMessage(err) });
        }
      }
    },

    openProject: async () => {
      try {
        const selected = await pickProjectRoot();
        if (!selected) {
          return;
        }
        await get().openProjectByPath(selected);
      } catch (err) {
        set({ error: formatErrorMessage(err) });
      }
    },

    openProjectByPath: async (projectRoot, name) => {
      await openProjectInternal(projectRoot, name);
    },

  refreshWorktrees: async () => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const worktrees = await safeListWorktrees(workspace.projectRoot);
    set({ worktrees });
  },

  refreshProviders: async () => {
    set({ providersLoading: true });
    try {
      const providers = await listProviders();
      set({ providers, providersLoading: false });
    } catch {
      set({ providersLoading: false });
    }
  },

  refreshProviderStatus: async (providerId) => {
    set({ providersLoading: true });
    try {
      const status = await checkProviderStatus(providerId);
      set((state) => {
        const exists = state.providers.some(
          (provider) => provider.id === providerId,
        );
        if (!exists) {
          return { providersLoading: false };
        }
        return {
          providersLoading: false,
          providers: state.providers.map((provider) =>
            provider.id === providerId
              ? {
                  ...provider,
                  installed: status.state !== 'notInstalled',
                  status,
                }
              : provider,
          ),
        };
      });
    } catch {
      set({ providersLoading: false });
    }
  },

  refreshAgyStatus: async () => {
    await get().refreshProviderStatus('agy');
  },

  selectFloor: async (floorId) => {
    const workspace = get().workspace;
    if (!workspace || workspace.activeFloorId === floorId) {
      return;
    }
    if (!workspace.floors.some((floor) => floor.id === floorId)) {
      return;
    }

    cancelPendingWorkspaceSave();
    clearAllEdgePulseTimers();
    const updated: Workspace = {
      ...workspace,
      activeFloorId: floorId,
      updatedAt: new Date().toISOString(),
    };
    set({
      workspace: updated,
      error: null,
      liftedNodeId: null,
      dockedNodeId: null,
      focusedNodeId: null,
      selectedEdgeId: null,
      edgeTraffic: {},
    });

    try {
      await saveWorkspace(updated.projectRoot, updated);
    } catch (err) {
      set({ error: formatErrorMessage(err) });
    }
  },

  updateFloorCamera: (floorId, camera) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }

    const floors = workspace.floors.map((floor) =>
      floor.id === floorId ? { ...floor, camera } : floor,
    );
    const updated: Workspace = {
      ...workspace,
      floors,
      updatedAt: new Date().toISOString(),
    };
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  setActiveFloorCamera: (camera) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      camera,
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  addCanvasNode: (node) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: [...floor.nodes, node],
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  renameCanvasNode: (nodeId, title) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    const validation = validateNodeTitle(title);
    if (!validation.ok) {
      return { ok: false, error: validation.error };
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor?.nodes.find((node) => node.id === nodeId);
    if (!activeFloor || !target) {
      return { ok: false, error: 'Nó não encontrado no Floor ativo.' };
    }
    if (target.title === validation.title) {
      return { ok: true };
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.map((node) =>
        node.id === nodeId ? { ...node, title: validation.title } : node,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true };
  },

  updateCanvasNodeRole: (nodeId, roleId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    const normalized = roleId?.trim() ? roleId.trim() : null;
    if (normalized !== null) {
      const validation = validateRoleId(normalized);
      if (!validation.ok) {
        return { ok: false, error: validation.error };
      }
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor?.nodes.find((node) => node.id === nodeId);
    if (!activeFloor || !target) {
      return { ok: false, error: 'Nó não encontrado no Floor ativo.' };
    }
    const currentRoleId = target.roleId ?? null;
    if (currentRoleId === normalized) {
      return { ok: true };
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.map((node) =>
        node.id === nodeId ? { ...node, roleId: normalized } : node,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true };
  },

  updateCanvasNodeMetadata: (nodeId, patch, options) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const entries = Object.entries(patch);
    if (entries.length === 0) {
      return;
    }
    const targetExists = workspace.floors.some((floor) =>
      floor.nodes.some((node) => node.id === nodeId),
    );
    if (!targetExists) {
      return;
    }

    const incomingSessionId =
      typeof patch.providerSessionId === 'string'
        ? patch.providerSessionId.trim()
        : '';

    let changed = false;
    let providerSessionIdChanged = false;
    const floors = workspace.floors.map((floor) => {
      let floorChanged = false;
      const nodes = floor.nodes.map((node) => {
        if (node.id !== nodeId) {
          if (
            incomingSessionId &&
            node.metadata.providerSessionId?.trim() === incomingSessionId
          ) {
            const nextMetadata = { ...node.metadata };
            delete nextMetadata.providerSessionId;
            floorChanged = true;
            providerSessionIdChanged = true;
            return { ...node, metadata: nextMetadata };
          }
          return node;
        }
        const nextMetadata = { ...node.metadata };
        let nodeChanged = false;
        for (const [key, value] of entries) {
          if (
            key === '__proto__' ||
            key === 'constructor' ||
            key === 'prototype'
          ) {
            continue;
          }
          const hasOwn = Object.prototype.hasOwnProperty.call(nextMetadata, key);
          if (value === null) {
            if (hasOwn) {
              delete nextMetadata[key];
              nodeChanged = true;
              if (key === 'providerSessionId') {
                providerSessionIdChanged = true;
              }
            }
          } else if (!hasOwn || nextMetadata[key] !== value) {
            nextMetadata[key] = value;
            nodeChanged = true;
            if (key === 'providerSessionId') {
              providerSessionIdChanged = true;
            }
          }
        }
        if (!nodeChanged) {
          return node;
        }
        floorChanged = true;
        return { ...node, metadata: nextMetadata };
      });
      if (!floorChanged) {
        return floor;
      }
      changed = true;
      return { ...floor, nodes };
    });
    if (!changed) {
      return;
    }
    const updated: Workspace = {
      ...workspace,
      floors,
      updatedAt: new Date().toISOString(),
    };
    set({ workspace: updated });
    const target: PendingSaveTarget = {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    };
    if (options?.immediate || providerSessionIdChanged) {
      cancelPendingWorkspaceSave();
      void persistWorkspaceForTarget(get, target, updated);
    } else {
      scheduleDebouncedSave(get, target);
    }
  },

  moveCanvasNode: (nodeId, x, y) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.map((node) =>
        node.id === nodeId ? { ...node, x, y } : node,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  resizeCanvasNode: (nodeId, width, height) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const clamped = clampNodeSize(width, height);
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.map((node) =>
        node.id === nodeId
          ? { ...node, width: clamped.width, height: clamped.height }
          : node,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  removeCanvasNode: (nodeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    terminalSessions.destroySession(nodeId);
    void clearSessionScrollback(workspace.projectRoot, nodeId).catch(
      () => undefined,
    );
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const removedEdgeIds = new Set(
      (activeFloor?.edges ?? [])
        .filter(
          (edge) =>
            edge.sourceNodeId === nodeId || edge.targetNodeId === nodeId,
        )
        .map((edge) => edge.id),
    );
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.filter((node) => node.id !== nodeId),
      edges: floor.edges.filter((edge) => !removedEdgeIds.has(edge.id)),
      bands: getFloorBands(floor).map((band) =>
        band.nodeIds.includes(nodeId)
          ? {
              ...band,
              nodeIds: band.nodeIds.filter((id) => id !== nodeId),
            }
          : band,
      ),
    }));
    set((state) => {
      const nextTraffic = { ...state.edgeTraffic };
      for (const edgeId of removedEdgeIds) {
        clearEdgePulseTimer(edgeId);
        delete nextTraffic[edgeId];
      }
      return {
        workspace: updated,
        liftedNodeId: state.liftedNodeId === nodeId ? null : state.liftedNodeId,
        dockedNodeId: state.dockedNodeId === nodeId ? null : state.dockedNodeId,
        focusedNodeId:
          state.focusedNodeId === nodeId ? null : state.focusedNodeId,
        selectedEdgeId:
          state.selectedEdgeId && removedEdgeIds.has(state.selectedEdgeId)
            ? null
            : state.selectedEdgeId,
        edgeTraffic: nextTraffic,
      };
    });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  addBand: (band) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (!activeFloor) {
      return { ok: false, error: 'Floor ativo não encontrado.' };
    }

    const titleValidation = validateBandTitle(band.title);
    if (!titleValidation.ok) {
      return { ok: false, error: titleValidation.error };
    }
    if (!isValidBandColor(band.color)) {
      return { ok: false, error: 'Cor de Band inválida.' };
    }
    if (!Number.isFinite(band.x) || !Number.isFinite(band.y)) {
      return { ok: false, error: 'Posição de Band inválida.' };
    }

    const existingBands = getFloorBands(activeFloor);
    const existingBandIds = existingBands.map((b) => b.id);
    const trimmedId = band.id.trim();
    const bandId =
      trimmedId && !existingBandIds.includes(trimmedId)
        ? trimmedId
        : buildBandId(existingBandIds);

    const floorNodeIds = new Set(activeFloor.nodes.map((node) => node.id));
    const uniqueNodeIds: string[] = [];
    const seen = new Set<string>();
    for (const nodeId of band.nodeIds) {
      if (floorNodeIds.has(nodeId) && !seen.has(nodeId)) {
        seen.add(nodeId);
        uniqueNodeIds.push(nodeId);
      }
    }

    const clamped = clampBandSize(band.width, band.height);
    const normalizedBand: Band = {
      id: bandId,
      title: titleValidation.title,
      color: band.color,
      x: band.x,
      y: band.y,
      width: clamped.width,
      height: clamped.height,
      collapsed: Boolean(band.collapsed),
      nodeIds: uniqueNodeIds,
    };

    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: [
        ...getFloorBands(floor).map((existing) => ({
          ...existing,
          nodeIds: existing.nodeIds.filter((id) => !seen.has(id)),
        })),
        normalizedBand,
      ],
    }));

    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true, band: normalizedBand };
  },

  renameBand: (bandId, title) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    const validation = validateBandTitle(title);
    if (!validation.ok) {
      return { ok: false, error: validation.error };
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor
      ? getFloorBands(activeFloor).find((band) => band.id === bandId)
      : undefined;
    if (!activeFloor || !target) {
      return { ok: false, error: 'Band não encontrado no Floor ativo.' };
    }
    if (target.title === validation.title) {
      return { ok: true };
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId ? { ...band, title: validation.title } : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true };
  },

  setBandColor: (bandId, color) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    if (!isValidBandColor(color)) {
      return { ok: false, error: 'Cor de Band inválida.' };
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor
      ? getFloorBands(activeFloor).find((band) => band.id === bandId)
      : undefined;
    if (!activeFloor || !target) {
      return { ok: false, error: 'Band não encontrado no Floor ativo.' };
    }
    if (target.color === color) {
      return { ok: true };
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId ? { ...band, color } : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true };
  },

  moveBand: (bandId, x, y) => {
    const workspace = get().workspace;
    if (!workspace || !Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor
      ? getFloorBands(activeFloor).find((band) => band.id === bandId)
      : undefined;
    if (!target) {
      return;
    }
    const dx = x - target.x;
    const dy = y - target.y;
    if (dx === 0 && dy === 0) {
      return;
    }
    const memberSet = new Set(target.nodeIds);
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId ? { ...band, x, y } : band,
      ),
      nodes: floor.nodes.map((node) =>
        memberSet.has(node.id)
          ? { ...node, x: node.x + dx, y: node.y + dy }
          : node,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  resizeBand: (bandId, width, height) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const clamped = clampBandSize(width, height);
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (
      !activeFloor ||
      !getFloorBands(activeFloor).some((band) => band.id === bandId)
    ) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId
          ? { ...band, width: clamped.width, height: clamped.height }
          : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  toggleBandCollapsed: (bandId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (
      !activeFloor ||
      !getFloorBands(activeFloor).some((band) => band.id === bandId)
    ) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId ? { ...band, collapsed: !band.collapsed } : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  fitBandToNodes: (bandId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor
      ? getFloorBands(activeFloor).find((band) => band.id === bandId)
      : undefined;
    if (!activeFloor || !target) {
      return;
    }
    const memberSet = new Set(target.nodeIds);
    const memberNodes = activeFloor.nodes.filter((node) =>
      memberSet.has(node.id),
    );
    const bounds = computeBandBoundsFromNodes(memberNodes);
    if (!bounds) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId
          ? {
              ...band,
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
            }
          : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  assignNodeToBand: (bandId, nodeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (!activeFloor) {
      return;
    }
    if (!activeFloor.nodes.some((node) => node.id === nodeId)) {
      return;
    }
    const bands = getFloorBands(activeFloor);
    if (!bands.some((band) => band.id === bandId)) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) => {
        if (band.id === bandId) {
          return band.nodeIds.includes(nodeId)
            ? band
            : { ...band, nodeIds: [...band.nodeIds, nodeId] };
        }
        return band.nodeIds.includes(nodeId)
          ? { ...band, nodeIds: band.nodeIds.filter((id) => id !== nodeId) }
          : band;
      }),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  removeNodeFromBand: (bandId, nodeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor
      ? getFloorBands(activeFloor).find((band) => band.id === bandId)
      : undefined;
    if (!target || !target.nodeIds.includes(nodeId)) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).map((band) =>
        band.id === bandId
          ? { ...band, nodeIds: band.nodeIds.filter((id) => id !== nodeId) }
          : band,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  removeBand: (bandId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (
      !activeFloor ||
      !getFloorBands(activeFloor).some((band) => band.id === bandId)
    ) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      bands: getFloorBands(floor).filter((band) => band.id !== bandId),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  addCableEdge: (sourceNodeId, targetNodeId, options) => {
    const workspace = get().workspace;
    if (!workspace) {
      return { ok: false, error: 'Nenhum workspace aberto.' };
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    if (!activeFloor) {
      return { ok: false, error: 'Floor ativo não encontrado.' };
    }

    const validation = validateCableConnection(
      activeFloor.nodes,
      activeFloor.edges,
      sourceNodeId,
      targetNodeId,
    );
    if (!validation.valid) {
      set({ error: validation.reason });
      return { ok: false, error: validation.reason };
    }

    const edge: CableEdge = {
      id: buildCableEdgeId(
        sourceNodeId,
        targetNodeId,
        activeFloor.edges.map((e) => e.id),
      ),
      sourceNodeId,
      targetNodeId,
      kind: options?.kind ?? 'control',
      label: options?.label ?? null,
      enabled: true,
      bidirectional: options?.bidirectional ?? false,
      manualGate: options?.manualGate ?? false,
    };

    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      edges: [...floor.edges, edge],
    }));
    set({ workspace: updated, selectedEdgeId: edge.id, error: null });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
    return { ok: true, edge };
  },

  removeCableEdge: (edgeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      edges: floor.edges.filter((edge) => edge.id !== edgeId),
    }));
    clearEdgePulseTimer(edgeId);
    set((state) => {
      const nextTraffic = { ...state.edgeTraffic };
      delete nextTraffic[edgeId];
      return {
        workspace: updated,
        selectedEdgeId:
          state.selectedEdgeId === edgeId ? null : state.selectedEdgeId,
        edgeTraffic: nextTraffic,
      };
    });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  toggleCableDirection: (edgeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const activeFloor = workspace.floors.find(
      (floor) => floor.id === workspace.activeFloorId,
    );
    const target = activeFloor?.edges.find((edge) => edge.id === edgeId);
    if (!activeFloor || !target) {
      return;
    }
    if (!target.bidirectional) {
      const reverseExists = activeFloor.edges.some(
        (edge) =>
          edge.id !== edgeId &&
          edge.sourceNodeId === target.targetNodeId &&
          edge.targetNodeId === target.sourceNodeId,
      );
      if (reverseExists) {
        set({
          error:
            'Já existe um cabo na direção inversa; remova-o antes de ativar modo bidirecional.',
        });
        return;
      }
    }

    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      edges: floor.edges.map((edge) =>
        edge.id === edgeId
          ? { ...edge, bidirectional: !edge.bidirectional }
          : edge,
      ),
    }));
    set({ workspace: updated, error: null });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  toggleCableManualGate: (edgeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      edges: floor.edges.map((edge) =>
        edge.id === edgeId ? { ...edge, manualGate: !edge.manualGate } : edge,
      ),
    }));
    set({ workspace: updated });
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
  },

  setSelectedEdge: (edgeId) => set({ selectedEdgeId: edgeId }),

  setEdgeTraffic: (edgeId, traffic) =>
    set((state) => ({
      edgeTraffic: {
        ...state.edgeTraffic,
        [edgeId]: traffic,
      },
    })),

  pulseEdgeTraffic: (edgeId) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }
    const originWorkspaceId = workspace.id;
    const originFloorId = workspace.activeFloorId;

    clearEdgePulseTimer(edgeId);
    set((state) => ({
      edgeTraffic: {
        ...state.edgeTraffic,
        [edgeId]: {
          queued: state.edgeTraffic[edgeId]?.queued ?? 0,
          pulsing: true,
        },
      },
    }));

    const timer = setTimeout(() => {
      edgePulseTimers.delete(edgeId);
      const latestWs = get().workspace;
      if (
        !latestWs ||
        latestWs.id !== originWorkspaceId ||
        latestWs.activeFloorId !== originFloorId
      ) {
        return;
      }
      const current = get().edgeTraffic[edgeId];
      if (!current?.pulsing) {
        return;
      }
      set((state) => ({
        edgeTraffic: {
          ...state.edgeTraffic,
          [edgeId]: {
            queued: state.edgeTraffic[edgeId]?.queued ?? 0,
            pulsing: false,
          },
        },
      }));
    }, 1500);
    edgePulseTimers.set(edgeId, timer);
  },

  setLiftedNode: (nodeId) =>
    set((state) => ({
      liftedNodeId: nodeId,
      dockedNodeId:
        nodeId && state.dockedNodeId === nodeId ? null : state.dockedNodeId,
    })),

  setDockedNode: (nodeId) =>
    set((state) => ({
      dockedNodeId: nodeId,
      liftedNodeId:
        nodeId && state.liftedNodeId === nodeId ? null : state.liftedNodeId,
    })),

  setFocusedNode: (nodeId) => set({ focusedNodeId: nodeId }),

  refreshBrokerSnapshot: async () => {
    const originWs = get().workspace;
    const originWorkspaceId = originWs?.id ?? null;
    const originFloorId = originWs?.activeFloorId ?? null;
    try {
      const snapshot = await getBrokerSnapshot();
      const latestWs = get().workspace;
      if (
        (latestWs?.id ?? null) !== originWorkspaceId ||
        (latestWs?.activeFloorId ?? null) !== originFloorId
      ) {
        return;
      }

      const pendingByCable = new Map<string, number>();
      if (originFloorId) {
        for (const msg of snapshot.messages) {
          if (
            msg.floorId === originFloorId &&
            (msg.ackStatus === 'awaitingApproval' ||
              msg.ackStatus === 'queued' ||
              msg.ackStatus === 'delivered')
          ) {
            pendingByCable.set(
              msg.cableId,
              (pendingByCable.get(msg.cableId) ?? 0) + 1,
            );
          }
        }
      }

      set((state) => {
        const nextTraffic: Record<string, EdgeTraffic> = {};
        const edgeIds = new Set([
          ...Object.keys(state.edgeTraffic),
          ...pendingByCable.keys(),
        ]);
        for (const edgeId of edgeIds) {
          const queued = pendingByCable.get(edgeId) ?? 0;
          const pulsing = state.edgeTraffic[edgeId]?.pulsing ?? false;
          if (queued > 0 || pulsing) {
            nextTraffic[edgeId] = { queued, pulsing };
          }
        }
        return {
          brokerSnapshot: snapshot,
          edgeTraffic: nextTraffic,
        };
      });
    } catch {
      // Broker IPC may be unavailable in standalone browser dev/tests.
    }
  },

  approveGatedMessage: async (messageId) => {
    await approveBrokerMessage(messageId);
    await get().refreshBrokerSnapshot();
  },

  rejectGatedMessage: async (messageId) => {
    await rejectBrokerMessage(messageId);
    await get().refreshBrokerSnapshot();
  },

  toggleLiftNode: (nodeId) =>
    set((state) => {
      if (state.liftedNodeId === nodeId) {
        return { liftedNodeId: null };
      }
      return {
        liftedNodeId: nodeId,
        dockedNodeId: state.dockedNodeId === nodeId ? null : state.dockedNodeId,
      };
    }),

  createNewFloor: async (params) => {
    const workspace = get().workspace;
    if (!workspace) {
      return false;
    }

    cancelPendingWorkspaceSave();
    const relativePath = buildWorktreeRelativePath(params.branch || params.name);
    set({ isBusy: true, error: null });
    let createdBranch: string;
    try {
      const result = await createFloor({
        projectRoot: workspace.projectRoot,
        branch: params.branch.trim(),
        path: relativePath,
        baseRef: params.baseRef?.trim() || null,
        copyEnv: params.copyEnv,
      });
      createdBranch = result.worktree.branch ?? params.branch.trim();
    } catch (err) {
      set({ isBusy: false, error: formatErrorMessage(err) });
      return false;
    }

    const newFloor: Floor = {
      id: buildFloorId(
        params.name,
        workspace.floors.map((f) => f.id),
      ),
      name: params.name.trim(),
      kind: 'worktree',
      workdir: relativePath,
      branch: createdBranch,
      camera: createDefaultCamera(),
      nodes: [],
      edges: [],
      bands: [],
    };

    const updated: Workspace = {
      ...workspace,
      activeFloorId: newFloor.id,
      floors: [...workspace.floors, newFloor],
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveWorkspace(updated.projectRoot, updated);
    } catch (saveErr) {
      const saveMessage = formatErrorMessage(saveErr);
      try {
        await removeFloor({
          projectRoot: workspace.projectRoot,
          floorId: newFloor.id,
          worktreePath: relativePath,
          force: false,
        });
        const worktrees = await safeListWorktrees(workspace.projectRoot);
        set({
          worktrees,
          isBusy: false,
          error: `Falha ao salvar workspace.json (${saveMessage}). A worktree recém-criada em ${relativePath} foi desfeita.`,
        });
      } catch (rollbackErr) {
        const worktrees = await safeListWorktrees(workspace.projectRoot);
        set({
          worktrees,
          isBusy: false,
          error: `Falha ao salvar workspace.json (${saveMessage}) e não foi possível desfazer a criação (${formatErrorMessage(rollbackErr)}). A worktree permanece em ${relativePath}.`,
        });
      }
      return false;
    }

    const worktrees = await safeListWorktrees(updated.projectRoot);
    set({
      workspace: updated,
      worktrees,
      isBusy: false,
      createFloorOpen: false,
      liftedNodeId: null,
      dockedNodeId: null,
    });
    return true;
  },

  confirmRemoveFloor: async (floorId, force) => {
    const workspace = get().workspace;
    if (!workspace) {
      return false;
    }

    const target = workspace.floors.find((f) => f.id === floorId);
    if (!target || target.kind === 'ground' || target.id === GROUND_FLOOR_ID) {
      set({
        error: 'Não é permitido remover o Ground Floor.',
        pendingRemoveFloorId: null,
      });
      return false;
    }

    cancelPendingWorkspaceSave();
    set({ isBusy: true, error: null });
    try {
      await removeFloor({
        projectRoot: workspace.projectRoot,
        floorId: target.id,
        worktreePath: target.workdir,
        force,
      });
    } catch (err) {
      set({ isBusy: false, error: formatErrorMessage(err) });
      return false;
    }
    terminalSessions.destroyFloorSessions(target.id);
    for (const removedNode of target.nodes) {
      void clearSessionScrollback(workspace.projectRoot, removedNode.id).catch(
        () => undefined,
      );
    }

    const remaining = workspace.floors.filter((f) => f.id !== target.id);
    const nextActiveId =
      workspace.activeFloorId === target.id
        ? (remaining.find((f) => f.kind === 'ground')?.id ??
          remaining[0]?.id ??
          GROUND_FLOOR_ID)
        : workspace.activeFloorId;

    const updated: Workspace = {
      ...workspace,
      activeFloorId: nextActiveId,
      floors: remaining,
      updatedAt: new Date().toISOString(),
    };

    const clearingFocus =
      workspace.activeFloorId === target.id
        ? {
            liftedNodeId: null,
            dockedNodeId: null,
            focusedNodeId: null,
            selectedEdgeId: null,
            edgeTraffic: {},
          }
        : {};
    if (workspace.activeFloorId === target.id) {
      clearAllEdgePulseTimers();
    }

    try {
      await saveWorkspace(updated.projectRoot, updated);
    } catch (saveErr) {
      const worktrees = await safeListWorktrees(updated.projectRoot);
      set({
        workspace: updated,
        worktrees,
        isBusy: false,
        pendingRemoveFloorId: null,
        ...clearingFocus,
        error: `A worktree "${target.workdir}" já foi removida do disco, mas workspace.json falhou ao salvar (${formatErrorMessage(saveErr)}).`,
      });
      return false;
    }

    const worktrees = await safeListWorktrees(updated.projectRoot);
    set({
      workspace: updated,
      worktrees,
      isBusy: false,
      pendingRemoveFloorId: null,
      ...clearingFocus,
    });
    return true;
  },

  completeFloorLanding: async (floorId, removedFloor) => {
    const workspace = get().workspace;
    if (!workspace) {
      return;
    }

    const originWorkspaceId = workspace.id;
    const originProjectRoot = workspace.projectRoot;
    const isSameWorkspace = () => {
      const latest = get().workspace;
      return (
        latest !== null &&
        latest.id === originWorkspaceId &&
        latest.projectRoot === originProjectRoot
      );
    };

    if (!removedFloor) {
      const worktrees = await safeListWorktrees(originProjectRoot);
      if (!isSameWorkspace()) {
        return;
      }
      set({ worktrees });
      return;
    }

    const target = workspace.floors.find((f) => f.id === floorId);
    if (!target || target.kind === 'ground' || target.id === GROUND_FLOOR_ID) {
      const worktrees = await safeListWorktrees(originProjectRoot);
      if (!isSameWorkspace()) {
        return;
      }
      set({ worktrees, pendingLandFloorId: null });
      return;
    }

    cancelPendingWorkspaceSave();
    terminalSessions.destroyFloorSessions(target.id);
    for (const removedNode of target.nodes) {
      void clearSessionScrollback(originProjectRoot, removedNode.id).catch(
        () => undefined,
      );
    }

    const remaining = workspace.floors.filter((f) => f.id !== target.id);
    const nextActiveId =
      workspace.activeFloorId === target.id
        ? (remaining.find((f) => f.kind === 'ground')?.id ??
          remaining[0]?.id ??
          GROUND_FLOOR_ID)
        : workspace.activeFloorId;

    const updated: Workspace = {
      ...workspace,
      activeFloorId: nextActiveId,
      floors: remaining,
      updatedAt: new Date().toISOString(),
    };

    const clearingFocus =
      workspace.activeFloorId === target.id
        ? {
            liftedNodeId: null,
            dockedNodeId: null,
            focusedNodeId: null,
            selectedEdgeId: null,
            edgeTraffic: {},
          }
        : {};
    if (workspace.activeFloorId === target.id) {
      clearAllEdgePulseTimers();
    }

    let saveError: string | null = null;
    try {
      await saveWorkspace(updated.projectRoot, updated);
    } catch (err) {
      saveError = `O Floor "${target.name}" foi mesclado e removido do disco, mas workspace.json falhou ao salvar (${formatErrorMessage(err)}).`;
    }

    if (!isSameWorkspace()) {
      return;
    }

    const worktrees = await safeListWorktrees(updated.projectRoot);
    if (!isSameWorkspace()) {
      return;
    }
    set({
      workspace: updated,
      worktrees,
      pendingLandFloorId: null,
      error: saveError,
      ...clearingFocus,
    });
  },
  };
});
