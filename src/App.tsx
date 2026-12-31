import { useEffect, useState } from 'react';
import { ActiveFloorStage } from './components/ActiveFloorStage';
import { AppUpdateModal } from './components/AppUpdateModal';
import { CreateFloorModal } from './components/CreateFloorModal';
import { CreateProjectModal } from './components/CreateProjectModal';
import { EmptyWorkspaceView } from './components/EmptyWorkspaceView';
import { FloorLandingModal } from './components/FloorLandingModal';
import { FloorsSidebar } from './components/FloorsSidebar';
import { CloseIcon, DownloadIcon } from './components/Icons';
import { RemoveFloorDialog } from './components/RemoveFloorDialog';
import { SettingsModal } from './components/SettingsModal';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { useAppUpdater } from './hooks/useAppUpdater';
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
  const updater = useAppUpdater();
  const [settingsOpen, setSettingsOpen] = useState(false);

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

  const updaterOverlay = (
    <>
      {updater.bannerVisible && !settingsOpen && updater.availableUpdate && (
        <div
          data-testid="app-update-banner"
          role="status"
          className="fixed right-4 bottom-4 z-40 flex items-center gap-3 rounded-xl border border-emerald-500/35 bg-zinc-900/95 px-3.5 py-2.5 text-xs text-zinc-100 shadow-2xl shadow-black/60 backdrop-blur-xs"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
            <DownloadIcon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <p className="font-medium text-zinc-100">
              Nova versão disponível:{' '}
              <span className="font-mono text-emerald-300">
                v{updater.availableUpdate.version}
              </span>
            </p>
            <p className="text-[11px] text-zinc-400">
              Instalada: v{updater.availableUpdate.currentVersion}
            </p>
          </div>
          <button
            type="button"
            data-testid="app-update-banner-open-btn"
            onClick={updater.openModal}
            className="shrink-0 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300"
          >
            Ver e atualizar
          </button>
          <button
            type="button"
            data-testid="app-update-banner-dismiss-btn"
            onClick={updater.dismissBanner}
            aria-label="Dispensar aviso de atualização"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {settingsOpen && (
        <SettingsModal
          appName={appName}
          activeProject={
            workspace
              ? { name: workspace.name, projectRoot: workspace.projectRoot }
              : null
          }
          updater={{
            status: updater.status,
            currentVersion: updater.currentVersion,
            availableUpdate: updater.availableUpdate,
            progress: updater.progress,
            error: updater.error,
            onCheckNow: () => void updater.checkNow({ manual: true }),
            onInstallUpdate: () => void updater.installUpdate(),
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {!settingsOpen && updater.modalOpen && updater.availableUpdate && (
        <AppUpdateModal
          update={updater.availableUpdate}
          status={updater.status}
          progress={updater.progress}
          error={updater.error}
          onClose={updater.closeModal}
          onInstall={() => void updater.installUpdate()}
        />
      )}
    </>
  );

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
        {updaterOverlay}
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
        currentVersion={updater.currentVersion}
        hasAvailableUpdate={updater.availableUpdate !== null}
        onOpenSettings={() => setSettingsOpen(true)}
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

      {updaterOverlay}
    </div>
  );
}
