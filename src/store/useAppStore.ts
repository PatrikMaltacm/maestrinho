import { create } from 'zustand';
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
  createDefaultCamera,
  type CameraState,
  type Floor,
  type Workspace,
} from '../types/workspace';

export interface CreateFloorParams {
  name: string;
  branch: string;
  baseRef?: string;
  copyEnv: boolean;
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

  setReady: (ready: boolean) => void;
  clearError: () => void;
  setCreateFloorOpen: (open: boolean) => void;
  requestRemoveFloor: (floorId: string | null) => void;

  openProject: () => Promise<void>;
  openProjectByPath: (projectRoot: string) => Promise<void>;
  refreshWorktrees: () => Promise<void>;
  selectFloor: (floorId: string) => Promise<void>;
  updateFloorCamera: (floorId: string, camera: CameraState) => void;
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

export const useAppStore = create<AppState>((set, get) => ({
  appName: 'maestrinho',
  isReady: true,
  workspace: null,
  worktrees: [],
  isBusy: false,
  error: null,
  createFloorOpen: false,
  pendingRemoveFloorId: null,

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
    set({ isBusy: true, error: null });
    try {
      const workspace = await openWorkspace(projectRoot);
      const worktrees = await safeListWorktrees(workspace.projectRoot);
      set({
        workspace,
        worktrees,
        isBusy: false,
        createFloorOpen: false,
        pendingRemoveFloorId: null,
      });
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

  selectFloor: async (floorId) => {
    const workspace = get().workspace;
    if (!workspace || workspace.activeFloorId === floorId) {
      return;
    }
    if (!workspace.floors.some((floor) => floor.id === floorId)) {
      return;
    }

    const updated: Workspace = {
      ...workspace,
      activeFloorId: floorId,
      updatedAt: new Date().toISOString(),
    };
    set({ workspace: updated, error: null });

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
    set({
      workspace: {
        ...workspace,
        floors,
        updatedAt: new Date().toISOString(),
      },
    });
  },

  createNewFloor: async (params) => {
    const workspace = get().workspace;
    if (!workspace) {
      return false;
    }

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

    try {
      await saveWorkspace(updated.projectRoot, updated);
    } catch (saveErr) {
      const worktrees = await safeListWorktrees(updated.projectRoot);
      set({
        workspace: updated,
        worktrees,
        isBusy: false,
        pendingRemoveFloorId: null,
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
    });
    return true;
  },
}));
