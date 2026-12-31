import { useEffect } from 'react';
import { ActiveFloorStage } from './components/ActiveFloorStage';
import { CreateFloorModal } from './components/CreateFloorModal';
import { CreateProjectModal } from './components/CreateProjectModal';
import { EmptyWorkspaceView } from './components/EmptyWorkspaceView';
import { FloorLandingModal } from './components/FloorLandingModal';
import { FloorsSidebar } from './components/FloorsSidebar';
import { RemoveFloorDialog } from './components/RemoveFloorDialog';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { onSessionBound } from './lib/sessionsClient';
import {
  clearAllEdgePulseTimers,
  flushPendingWorkspaceSave,
  useAppStore,
} from './store/useAppStore';

export default function App() {
  const appName = useAppStore((state) => state.appName);
  const projects = useAppStore((state) => state.projects);
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const workspace = useAppStore((state) => state.workspace);
  const worktrees = useAppStore((state) => state.worktrees);
  const isBusy = useAppStore((state) => state.isBusy);
  const error = useAppStore((state) => state.error);
  const createProjectOpen = useAppStore((state) => state.createProjectOpen);
  const createFloorOpen = useAppStore((state) => state.createFloorOpen);
  const pendingRemoveFloorId = useAppStore(
    (state) => state.pendingRemoveFloorId,
  );
  const pendingLandFloorId = useAppStore((state) => state.pendingLandFloorId);

  const bootstrapProjects = useAppStore((state) => state.bootstrapProjects);
  const setCreateProjectOpen = useAppStore(
    (state) => state.setCreateProjectOpen,
  );
  const createProject = useAppStore((state) => state.createProject);
  const selectProject = useAppStore((state) => state.selectProject);
  const removeProject = useAppStore((state) => state.removeProject);
  const clearError = useAppStore((state) => state.clearError);
  const selectFloor = useAppStore((state) => state.selectFloor);
  const setCreateFloorOpen = useAppStore((state) => state.setCreateFloorOpen);
  const requestRemoveFloor = useAppStore((state) => state.requestRemoveFloor);
  const requestLandFloor = useAppStore((state) => state.requestLandFloor);
  const createNewFloor = useAppStore((state) => state.createNewFloor);
  const confirmRemoveFloor = useAppStore((state) => state.confirmRemoveFloor);
  const completeFloorLanding = useAppStore(
    (state) => state.completeFloorLanding,
  );

  useEffect(() => {
    void bootstrapProjects();
  }, [bootstrapProjects]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void onSessionBound((payload) => {
      const currentWorkspace = useAppStore.getState().workspace;
      if (
        !currentWorkspace ||
        payload.projectRoot !== currentWorkspace.projectRoot
      ) {
        return;
      }
      const providerSessionId = payload.providerSessionId.trim();
      if (!providerSessionId) {
        return;
      }
      useAppStore
        .getState()
        .updateCanvasNodeMetadata(
          payload.nodeId,
          { providerSessionId },
          { immediate: true },
        );
    })
      .then((fn) => {
        if (!active) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {
        // Ignore Tauri event listener setup outside Tauri runtime (e.g., standalone browser/tests).
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const handleBeforeUnload = () => {
      void flushPendingWorkspaceSave();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      void flushPendingWorkspaceSave();
      clearAllEdgePulseTimers();
    };
  }, []);

  if (projects.length === 0 && !workspace) {
    return (
      <>
        <EmptyWorkspaceView
          appName={appName}
          isBusy={isBusy}
          error={createProjectOpen ? null : error}
          onCreateProject={() => setCreateProjectOpen(true)}
          onDismissError={clearError}
        />
        {createProjectOpen && (
          <CreateProjectModal
            isBusy={isBusy}
            error={error}
            onCancel={() => setCreateProjectOpen(false)}
            onSubmit={createProject}
          />
        )}
      </>
    );
  }

  const activeFloor = workspace
    ? (workspace.floors.find((f) => f.id === workspace.activeFloorId) ??
      workspace.floors[0])
    : undefined;
  const pendingRemoveFloor =
    workspace && pendingRemoveFloorId
      ? workspace.floors.find((f) => f.id === pendingRemoveFloorId)
      : undefined;
  const pendingLandFloor =
    workspace && pendingLandFloorId
      ? workspace.floors.find((f) => f.id === pendingLandFloorId)
      : undefined;

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <WorkspaceSidebar
        appName={appName}
        projects={projects}
        activeProjectId={activeProjectId}
        isBusy={isBusy}
        onSelectProject={(projectId) => void selectProject(projectId)}
        onOpenCreateProject={() => setCreateProjectOpen(true)}
        onRemoveProject={(projectId) => void removeProject(projectId)}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        {workspace && activeFloor ? (
          <ActiveFloorStage
            projectRoot={workspace.projectRoot}
            floor={activeFloor}
            error={
              createProjectOpen ||
              createFloorOpen ||
              pendingRemoveFloor ||
              pendingLandFloor
                ? null
                : error
            }
            onDismissError={clearError}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-zinc-300">
            <div className="w-full max-w-md rounded-xl border border-zinc-800/90 bg-zinc-900/75 p-6 text-center shadow-2xl shadow-black/40">
              <p className="text-sm font-medium text-zinc-100">
                Não foi possível abrir o projeto selecionado
              </p>
              <p className="mt-1.5 text-xs text-zinc-400">
                Selecione outro projeto na barra lateral ou crie um novo.
              </p>
              {error && !createProjectOpen && (
                <div
                  role="alert"
                  className="mt-4 flex items-start justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-left text-xs text-rose-200"
                >
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={clearError}
                    className="shrink-0 text-rose-300 transition hover:text-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-400"
                    aria-label="Dispensar erro"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {workspace && (
        <FloorsSidebar
          workspace={workspace}
          worktrees={worktrees}
          isBusy={isBusy}
          onSelectFloor={(floorId) => void selectFloor(floorId)}
          onOpenCreateFloor={() => setCreateFloorOpen(true)}
          onRequestRemoveFloor={(floorId) => requestRemoveFloor(floorId)}
          onRequestLandFloor={(floorId) => requestLandFloor(floorId)}
        />
      )}

      {createProjectOpen && (
        <CreateProjectModal
          isBusy={isBusy}
          error={error}
          onCancel={() => setCreateProjectOpen(false)}
          onSubmit={createProject}
        />
      )}

      {workspace && createFloorOpen && (
        <CreateFloorModal
          projectRoot={workspace.projectRoot}
          isBusy={isBusy}
          error={error}
          onCancel={() => setCreateFloorOpen(false)}
          onSubmit={createNewFloor}
        />
      )}

      {workspace && pendingRemoveFloor && (
        <RemoveFloorDialog
          projectRoot={workspace.projectRoot}
          floor={pendingRemoveFloor}
          isBusy={isBusy}
          error={error}
          onCancel={() => requestRemoveFloor(null)}
          onConfirm={confirmRemoveFloor}
        />
      )}

      {workspace && pendingLandFloor && (
        <FloorLandingModal
          projectRoot={workspace.projectRoot}
          floor={pendingLandFloor}
          worktrees={worktrees}
          onClose={() => requestLandFloor(null)}
          onFloorMerged={async (result) => {
            await completeFloorLanding(
              pendingLandFloor.id,
              result.removedFloor,
            );
          }}
        />
      )}
    </div>
  );
}
