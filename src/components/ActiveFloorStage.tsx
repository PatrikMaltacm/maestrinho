import { useCallback, useEffect, useRef, useState } from 'react';
import { BandLayer } from './BandLayer';
import { FileTreeDrawer } from './FileTreeDrawer';
import { MarkdownNoteNode } from './MarkdownNoteNode';
import { PromptComposer } from './PromptComposer';
import { RolesModal } from './RolesModal';
import { SpatialCanvas } from './SpatialCanvas';
import { TerminalNode } from './TerminalNode';
import { getFloorBands } from '../lib/bandHelpers';
import { syncBrokerTopology } from '../lib/brokerClient';
import {
  computeNodesBounds,
  fitBoundsToViewport,
} from '../lib/canvasMath';
import { formatErrorMessage, resolveFloorCwd } from '../lib/floorHelpers';
import { createNote, isNoteError } from '../lib/notesClient';
import { listRoles, type AgentRole } from '../lib/rolesClient';
import { useAppStore } from '../store/useAppStore';
import type { Band, CanvasNode, Floor } from '../types/workspace';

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
  const focusedNodeId = useAppStore((state) => state.focusedNodeId);
  const selectedEdgeId = useAppStore((state) => state.selectedEdgeId);
  const edgeTraffic = useAppStore((state) => state.edgeTraffic);
  const brokerSnapshot = useAppStore((state) => state.brokerSnapshot);
  const providers = useAppStore((state) => state.providers);
  const providersLoading = useAppStore((state) => state.providersLoading);
  const refreshProviders = useAppStore((state) => state.refreshProviders);
  const refreshBrokerSnapshot = useAppStore(
    (state) => state.refreshBrokerSnapshot,
  );
  const approveGatedMessage = useAppStore(
    (state) => state.approveGatedMessage,
  );
  const rejectGatedMessage = useAppStore((state) => state.rejectGatedMessage);
  const setActiveFloorCamera = useAppStore(
    (state) => state.setActiveFloorCamera,
  );
  const addCanvasNode = useAppStore((state) => state.addCanvasNode);
  const renameCanvasNode = useAppStore((state) => state.renameCanvasNode);
  const moveCanvasNode = useAppStore((state) => state.moveCanvasNode);
  const resizeCanvasNode = useAppStore((state) => state.resizeCanvasNode);
  const removeCanvasNode = useAppStore((state) => state.removeCanvasNode);
  const addBand = useAppStore((state) => state.addBand);
  const renameBand = useAppStore((state) => state.renameBand);
  const setBandColor = useAppStore((state) => state.setBandColor);
  const moveBand = useAppStore((state) => state.moveBand);
  const resizeBand = useAppStore((state) => state.resizeBand);
  const toggleBandCollapsed = useAppStore((state) => state.toggleBandCollapsed);
  const fitBandToNodes = useAppStore((state) => state.fitBandToNodes);
  const assignNodeToBand = useAppStore((state) => state.assignNodeToBand);
  const removeNodeFromBand = useAppStore((state) => state.removeNodeFromBand);
  const removeBand = useAppStore((state) => state.removeBand);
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
  const setFocusedNode = useAppStore((state) => state.setFocusedNode);
  const toggleLiftNode = useAppStore((state) => state.toggleLiftNode);

  const floorRoot = resolveFloorCwd(projectRoot, floor.workdir);
  const [roles, setRoles] = useState<AgentRole[]>([]);
  const [rolesModalOpen, setRolesModalOpen] = useState(false);
  const [fileTreeOpen, setFileTreeOpen] = useState(false);
  const activeProjectRootRef = useRef(projectRoot);
  const rolesReqSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeProjectRootRef.current = projectRoot;
  }, [projectRoot]);

  const refreshRoles = useCallback(async () => {
    const reqRoot = projectRoot;
    const reqSeq = ++rolesReqSeqRef.current;
    try {
      const loaded = await listRoles(reqRoot);
      if (
        mountedRef.current &&
        activeProjectRootRef.current === reqRoot &&
        rolesReqSeqRef.current === reqSeq
      ) {
        setRoles(loaded);
      }
    } catch {
      // Roles IPC may be unavailable outside the Tauri runtime.
    }
  }, [projectRoot]);

  useEffect(() => {
    const reqRoot = projectRoot;
    const reqSeq = ++rolesReqSeqRef.current;
    void listRoles(reqRoot)
      .then((loaded) => {
        if (
          mountedRef.current &&
          activeProjectRootRef.current === reqRoot &&
          rolesReqSeqRef.current === reqSeq
        ) {
          setRoles(loaded);
        }
      })
      .catch(() => {
        // Roles IPC may be unavailable outside the Tauri runtime.
      });
  }, [projectRoot]);

  // Keep Broker ACL topology synced with the active Floor without noisy errors in browser dev/tests.
  useEffect(() => {
    const timer = setTimeout(() => {
      void syncBrokerTopology({
        projectRoot,
        floorId: floor.id,
        floorRoot,
        nodes: floor.nodes,
        edges: floor.edges,
      })
        .then(() => refreshBrokerSnapshot())
        .catch(() => {
          // Broker IPC may be unavailable outside the Tauri runtime.
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [projectRoot, floor.id, floorRoot, floor.nodes, floor.edges, refreshBrokerSnapshot]);

  // Gently poll Broker snapshot so newly gated messages surface in the Prompt Composer.
  useEffect(() => {
    const timer = setInterval(() => {
      void refreshBrokerSnapshot();
    }, 2500);
    return () => clearInterval(timer);
  }, [refreshBrokerSnapshot]);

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

  const handleFocusBand = useCallback(
    (band: Band) => {
      const canvasEl = document.querySelector('[data-testid="spatial-canvas"]');
      const viewport =
        canvasEl instanceof HTMLElement &&
        canvasEl.clientWidth > 0 &&
        canvasEl.clientHeight > 0
          ? { width: canvasEl.clientWidth, height: canvasEl.clientHeight }
          : { width: 1200, height: 720 };

      const memberSet = new Set(band.nodeIds);
      const memberNodes = floor.nodes.filter((node) => memberSet.has(node.id));
      const bounds =
        band.collapsed && memberNodes.length > 0
          ? (computeNodesBounds(memberNodes) ?? {
              x: band.x,
              y: band.y,
              width: band.width,
              height: band.height,
            })
          : {
              x: band.x,
              y: band.y,
              width: band.width,
              height: band.height,
            };
      setActiveFloorCamera(fitBoundsToViewport(bounds, viewport));
    },
    [floor.nodes, setActiveFloorCamera],
  );

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden">
      {fileTreeOpen && (
        <FileTreeDrawer
          floorId={floor.id}
          floorRoot={floorRoot}
          onClose={() => setFileTreeOpen(false)}
        />
      )}
      <div className="flex min-w-0 flex-1 overflow-hidden">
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
          roles={roles}
          onRefreshProviders={() => void refreshProviders()}
          onOpenRoles={() => setRolesModalOpen(true)}
          fileTreeOpen={fileTreeOpen}
          onToggleFileTree={() => setFileTreeOpen((prev) => !prev)}
        overlayLayer={
          <BandLayer
            bands={getFloorBands(floor)}
            nodes={floor.nodes}
            zoom={floor.camera.zoom}
            onMoveBand={moveBand}
            onResizeBand={resizeBand}
            onRenameBand={renameBand}
            onSetBandColor={setBandColor}
            onToggleCollapse={toggleBandCollapsed}
            onFitBand={fitBandToNodes}
            onFocusBand={handleFocusBand}
            onAssignNode={assignNodeToBand}
            onRemoveNode={removeNodeFromBand}
            onRemoveBand={removeBand}
          />
        }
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
              onFocusNode={setFocusedNode}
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
      floatingLayer={
        <PromptComposer
          key={`${floor.id}:${floorRoot}`}
          floorId={floor.id}
          floorRoot={floorRoot}
          nodes={floor.nodes}
          liftedNodeId={liftedNodeId}
          dockedNodeId={dockedNodeId}
          focusedNodeId={focusedNodeId}
          brokerSnapshot={brokerSnapshot}
          onRefreshBroker={refreshBrokerSnapshot}
          onApproveMessage={approveGatedMessage}
          onRejectMessage={rejectGatedMessage}
        />
      }
      onDismissError={onDismissError}
      onCameraChange={setActiveFloorCamera}
      onAddNode={addCanvasNode}
      onAddBand={(band) => {
        addBand(band);
      }}
      onCreateNote={handleCreateNote}
      onMoveNode={moveCanvasNode}
      onResizeNode={resizeCanvasNode}
      onRenameNode={renameCanvasNode}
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
      </div>
      {rolesModalOpen && (
        <RolesModal
          key={`${projectRoot}:${floorRoot}`}
          projectRoot={projectRoot}
          floorRoot={floorRoot}
          roles={roles}
          onRolesChanged={refreshRoles}
          onClose={() => setRolesModalOpen(false)}
        />
      )}
    </div>
  );
}
