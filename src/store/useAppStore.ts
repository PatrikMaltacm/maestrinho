import { create } from 'zustand';
import { clampNodeSize } from '../lib/canvasMath';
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

interface PendingSaveTarget {
  workspaceId: string;
  projectRoot: string;
}

let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSaveTarget: PendingSaveTarget | null = null;

export function cancelPendingWorkspaceSave(): void {
  if (pendingSaveTimer !== null) {
    clearTimeout(pendingSaveTimer);
    pendingSaveTimer = null;
  }
  pendingSaveTarget = null;
}

interface AppState {
  appName: string;
  isReady: boolean;
  workspace: Workspace | null;
  worktrees: WorktreeInfo[];
  isBusy: boolean;
  error: string | null;
  createFloorOpen: boolean;
  pendingRemoveFloorId: string | null;
  liftedNodeId: string | null;
  dockedNodeId: string | null;
  providers: ProviderInfo[];
  providersLoading: boolean;

  setReady: (ready: boolean) => void;
  clearError: () => void;
  setCreateFloorOpen: (open: boolean) => void;
  requestRemoveFloor: (floorId: string | null) => void;

  openProject: () => Promise<void>;
  openProjectByPath: (projectRoot: string) => Promise<void>;
  refreshWorktrees: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshAgyStatus: () => Promise<void>;
  selectFloor: (floorId: string) => Promise<void>;
  updateFloorCamera: (floorId: string, camera: CameraState) => void;
  setActiveFloorCamera: (camera: CameraState) => void;
  addCanvasNode: (node: CanvasNode) => void;
  moveCanvasNode: (nodeId: string, x: number, y: number) => void;
  resizeCanvasNode: (nodeId: string, width: number, height: number) => void;
  removeCanvasNode: (nodeId: string) => void;
  setLiftedNode: (nodeId: string | null) => void;
  setDockedNode: (nodeId: string | null) => void;
  toggleLiftNode: (nodeId: string) => void;
  createNewFloor: (params: CreateFloorParams) => Promise<boolean>;
  confirmRemoveFloor: (floorId: string, force: boolean) => Promise<boolean>;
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
    if (
      !current ||
      current.id !== scheduled.workspaceId ||
      current.projectRoot !== scheduled.projectRoot
    ) {
      return;
    }

    void saveWorkspace(current.projectRoot, current).catch((err: unknown) => {
      const latest = get().workspace;
      if (latest && latest.id === scheduled.workspaceId) {
        useAppStore.setState({ error: formatErrorMessage(err) });
      }
    });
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

export const useAppStore = create<AppState>((set, get) => ({
  appName: 'maestrinho',
  isReady: true,
  workspace: null,
  worktrees: [],
  isBusy: false,
  error: null,
  createFloorOpen: false,
  pendingRemoveFloorId: null,
  liftedNodeId: null,
  dockedNodeId: null,
  providers: [],
  providersLoading: false,

  setReady: (ready) => set({ isReady: ready }),
  clearError: () => set({ error: null }),
  setCreateFloorOpen: (open) => set({ createFloorOpen: open, error: null }),
  requestRemoveFloor: (floorId) =>
    set({ pendingRemoveFloorId: floorId, error: null }),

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

  openProjectByPath: async (projectRoot) => {
    cancelPendingWorkspaceSave();
    const previous = get().workspace;
    set({ isBusy: true, error: null });
    try {
      const workspace = await openWorkspace(projectRoot);
      if (previous && previous.id !== workspace.id) {
        terminalSessions.destroyAll();
      }
      const worktrees = await safeListWorktrees(workspace.projectRoot);
      set({
        workspace,
        worktrees,
        isBusy: false,
        createFloorOpen: false,
        pendingRemoveFloorId: null,
        liftedNodeId: null,
        dockedNodeId: null,
      });
      void get().refreshProviders();
    } catch (err) {
      set({ isBusy: false, error: formatErrorMessage(err) });
    }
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

  refreshAgyStatus: async () => {
    set({ providersLoading: true });
    try {
      const status = await checkProviderStatus('agy');
      set((state) => {
        const exists = state.providers.some((provider) => provider.id === 'agy');
        if (!exists) {
          return { providersLoading: false };
        }
        return {
          providersLoading: false,
          providers: state.providers.map((provider) =>
            provider.id === 'agy'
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

  selectFloor: async (floorId) => {
    const workspace = get().workspace;
    if (!workspace || workspace.activeFloorId === floorId) {
      return;
    }
    if (!workspace.floors.some((floor) => floor.id === floorId)) {
      return;
    }

    cancelPendingWorkspaceSave();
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
    const updated = mapActiveFloor(workspace, (floor) => ({
      ...floor,
      nodes: floor.nodes.filter((node) => node.id !== nodeId),
      edges: floor.edges.filter(
        (edge) => edge.sourceNodeId !== nodeId && edge.targetNodeId !== nodeId,
      ),
    }));
    set((state) => ({
      workspace: updated,
      liftedNodeId: state.liftedNodeId === nodeId ? null : state.liftedNodeId,
      dockedNodeId: state.dockedNodeId === nodeId ? null : state.dockedNodeId,
    }));
    scheduleDebouncedSave(get, {
      workspaceId: updated.id,
      projectRoot: updated.projectRoot,
    });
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
        ? { liftedNodeId: null, dockedNodeId: null }
        : {};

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
}));
