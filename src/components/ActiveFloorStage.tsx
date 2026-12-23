import { MarkdownNoteNode } from './MarkdownNoteNode';
import { SpatialCanvas } from './SpatialCanvas';
import { TerminalNode } from './TerminalNode';
import { formatErrorMessage, resolveFloorCwd } from '../lib/floorHelpers';
import { createNote, isNoteError } from '../lib/notesClient';
import { useAppStore } from '../store/useAppStore';
import type { CanvasNode, Floor } from '../types/workspace';

interface ActiveFloorStageProps {
  projectRoot: string;
  floor: Floor;
  error: string | null;
  onDismissError: () => void;
}

export function ActiveFloorStage({
  projectRoot,
  floor,
  error,
  onDismissError,
}: ActiveFloorStageProps) {
  const liftedNodeId = useAppStore((state) => state.liftedNodeId);
  const dockedNodeId = useAppStore((state) => state.dockedNodeId);
  const selectedEdgeId = useAppStore((state) => state.selectedEdgeId);
  const edgeTraffic = useAppStore((state) => state.edgeTraffic);
  const providers = useAppStore((state) => state.providers);
  const providersLoading = useAppStore((state) => state.providersLoading);
  const refreshProviders = useAppStore((state) => state.refreshProviders);
  const setActiveFloorCamera = useAppStore(
    (state) => state.setActiveFloorCamera,
  );
  const addCanvasNode = useAppStore((state) => state.addCanvasNode);
  const moveCanvasNode = useAppStore((state) => state.moveCanvasNode);
  const resizeCanvasNode = useAppStore((state) => state.resizeCanvasNode);
  const removeCanvasNode = useAppStore((state) => state.removeCanvasNode);
  const addCableEdge = useAppStore((state) => state.addCableEdge);
  const removeCableEdge = useAppStore((state) => state.removeCableEdge);
  const toggleCableDirection = useAppStore(
    (state) => state.toggleCableDirection,
  );
  const toggleCableManualGate = useAppStore(
    (state) => state.toggleCableManualGate,
  );
  const setSelectedEdge = useAppStore((state) => state.setSelectedEdge);
  const setLiftedNode = useAppStore((state) => state.setLiftedNode);
  const setDockedNode = useAppStore((state) => state.setDockedNode);
  const toggleLiftNode = useAppStore((state) => state.toggleLiftNode);

  const handleCreateNote = (suggested: CanvasNode) => {
    const originProjectRoot = projectRoot;
    const originFloorId = floor.id;
    const floorRoot = resolveFloorCwd(projectRoot, floor.workdir);
    void createNote(floorRoot, suggested.title)
      .then((doc) => {
        const ws = useAppStore.getState().workspace;
        if (
          ws?.projectRoot !== originProjectRoot ||
          ws.activeFloorId !== originFloorId
        ) {
          return;
        }
        addCanvasNode({
          ...suggested,
          contentRef: doc.contentRef,
        });
      })
      .catch((err: unknown) => {
        const ws = useAppStore.getState().workspace;
        if (ws?.projectRoot !== originProjectRoot) {
          return;
        }
        useAppStore.setState({
          error: isNoteError(err) ? err.message : formatErrorMessage(err),
        });
      });
  };

  return (
    <SpatialCanvas
      projectRoot={projectRoot}
      floor={floor}
      error={error}
      liftedNodeId={liftedNodeId}
      dockedNodeId={dockedNodeId}
      selectedEdgeId={selectedEdgeId}
      edgeTraffic={edgeTraffic}
      providers={providers}
      providersLoading={providersLoading}
      onRefreshProviders={() => void refreshProviders()}
      renderNodeContent={(node, ctx) => {
        if (node.kind === 'terminal' || node.kind === 'agent') {
          return (
            <TerminalNode
              projectRoot={projectRoot}
              floor={floor}
              node={node}
              zoom={ctx.zoom}
              isVisible={ctx.isVisible}
              isLifted={ctx.isLifted}
              isDocked={ctx.isDocked}
              providers={providers}
              providersLoading={providersLoading}
              onRefreshProviders={() => void refreshProviders()}
            />
          );
        }
        if (node.kind === 'note') {
          return (
            <MarkdownNoteNode
              projectRoot={projectRoot}
              floor={floor}
              node={node}
            />
          );
        }
        return null;
      }}
      onDismissError={onDismissError}
      onCameraChange={setActiveFloorCamera}
      onAddNode={addCanvasNode}
      onCreateNote={handleCreateNote}
      onMoveNode={moveCanvasNode}
      onResizeNode={resizeCanvasNode}
      onRemoveNode={removeCanvasNode}
      onAddCableEdge={(sourceId, targetId) => {
        addCableEdge(sourceId, targetId);
      }}
      onRemoveCableEdge={removeCableEdge}
      onToggleCableDirection={toggleCableDirection}
      onToggleCableManualGate={toggleCableManualGate}
      onSelectEdge={setSelectedEdge}
      onSetLiftedNode={setLiftedNode}
      onSetDockedNode={setDockedNode}
      onToggleLiftNode={toggleLiftNode}
    />
  );
}
