import { SpatialCanvas } from './SpatialCanvas';
import { useAppStore } from '../store/useAppStore';
import type { Floor } from '../types/workspace';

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
  const setActiveFloorCamera = useAppStore(
    (state) => state.setActiveFloorCamera,
  );
  const addCanvasNode = useAppStore((state) => state.addCanvasNode);
  const moveCanvasNode = useAppStore((state) => state.moveCanvasNode);
  const resizeCanvasNode = useAppStore((state) => state.resizeCanvasNode);
  const removeCanvasNode = useAppStore((state) => state.removeCanvasNode);
  const setLiftedNode = useAppStore((state) => state.setLiftedNode);
  const setDockedNode = useAppStore((state) => state.setDockedNode);
  const toggleLiftNode = useAppStore((state) => state.toggleLiftNode);

  return (
    <SpatialCanvas
      projectRoot={projectRoot}
      floor={floor}
      error={error}
      liftedNodeId={liftedNodeId}
      dockedNodeId={dockedNodeId}
      onDismissError={onDismissError}
      onCameraChange={setActiveFloorCamera}
      onAddNode={addCanvasNode}
      onMoveNode={moveCanvasNode}
      onResizeNode={resizeCanvasNode}
      onRemoveNode={removeCanvasNode}
      onSetLiftedNode={setLiftedNode}
      onSetDockedNode={setDockedNode}
      onToggleLiftNode={toggleLiftNode}
    />
  );
}
