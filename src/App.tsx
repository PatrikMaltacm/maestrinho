import { useEffect } from 'react';
import { ActiveFloorStage } from './components/ActiveFloorStage';
import { CreateFloorModal } from './components/CreateFloorModal';
import { EmptyWorkspaceView } from './components/EmptyWorkspaceView';
import { RemoveFloorDialog } from './components/RemoveFloorDialog';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import {
  cancelPendingWorkspaceSave,
  clearAllEdgePulseTimers,
  useAppStore,
} from './store/useAppStore';

export default function App() {
  const appName = useAppStore((state) => state.appName);
  const workspace = useAppStore((state) => state.workspace);
  const worktrees = useAppStore((state) => state.worktrees);
  const isBusy = useAppStore((state) => state.isBusy);
  const error = useAppStore((state) => state.error);
  const createFloorOpen = useAppStore((state) => state.createFloorOpen);
  const pendingRemoveFloorId = useAppStore(
    (state) => state.pendingRemoveFloorId,
  );

  const openProject = useAppStore((state) => state.openProject);
  const clearError = useAppStore((state) => state.clearError);
  const selectFloor = useAppStore((state) => state.selectFloor);
  const setCreateFloorOpen = useAppStore((state) => state.setCreateFloorOpen);
  const requestRemoveFloor = useAppStore((state) => state.requestRemoveFloor);
  const createNewFloor = useAppStore((state) => state.createNewFloor);
  const confirmRemoveFloor = useAppStore((state) => state.confirmRemoveFloor);

  useEffect(
    () => () => {
      cancelPendingWorkspaceSave();
      clearAllEdgePulseTimers();
    },
    [],
  );

  if (!workspace) {
    return (
      <EmptyWorkspaceView
        appName={appName}
        isBusy={isBusy}
        error={error}
        onOpenProject={() => void openProject()}
        onDismissError={clearError}
      />
    );
  }

  const activeFloor =
    workspace.floors.find((f) => f.id === workspace.activeFloorId) ??
    workspace.floors[0];
  const pendingRemoveFloor = pendingRemoveFloorId
    ? workspace.floors.find((f) => f.id === pendingRemoveFloorId)
    : undefined;

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <WorkspaceSidebar
        workspace={workspace}
        worktrees={worktrees}
        isBusy={isBusy}
        onSwitchProject={() => void openProject()}
        onSelectFloor={(floorId) => void selectFloor(floorId)}
        onOpenCreateFloor={() => setCreateFloorOpen(true)}
        onRequestRemoveFloor={(floorId) => requestRemoveFloor(floorId)}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        {activeFloor && (
          <ActiveFloorStage
            projectRoot={workspace.projectRoot}
            floor={activeFloor}
            error={createFloorOpen || pendingRemoveFloor ? null : error}
            onDismissError={clearError}
          />
        )}
      </main>

      {createFloorOpen && (
        <CreateFloorModal
          projectRoot={workspace.projectRoot}
          isBusy={isBusy}
          error={error}
          onCancel={() => setCreateFloorOpen(false)}
          onSubmit={createNewFloor}
        />
      )}

      {pendingRemoveFloor && (
        <RemoveFloorDialog
          projectRoot={workspace.projectRoot}
          floor={pendingRemoveFloor}
          isBusy={isBusy}
          error={error}
          onCancel={() => requestRemoveFloor(null)}
          onConfirm={confirmRemoveFloor}
        />
      )}
    </div>
  );
}
