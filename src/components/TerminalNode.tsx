import { useEffect, useRef, useState } from 'react';
import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { resolveFloorCwd } from '../lib/floorHelpers';
import {
  resolveProviderLaunch,
  resolveProviderLogin,
  toPtySpawnRequest,
  type ProviderInfo,
} from '../lib/providersClient';
import {
  terminalSessions,
  type TerminalSnapshot,
} from '../lib/terminalSessions';
import { webglPool } from '../lib/webglPool';
import type { CanvasNode, Floor } from '../types/workspace';
import { AgyStatusBadge } from './AgyStatusBadge';

interface TerminalNodeProps {
  projectRoot: string;
  floor: Floor;
  node: CanvasNode;
  zoom: number;
  isVisible: boolean;
  isLifted: boolean;
  isDocked: boolean;
  providers: readonly ProviderInfo[];
  providersLoading: boolean;
  onRefreshProviders: () => void;
  onFocusNode?: (nodeId: string) => void;
}

export function TerminalNode({
  projectRoot,
  floor,
  node,
  zoom,
  isVisible,
  isLifted,
  isDocked,
  providers,
  providersLoading,
  onRefreshProviders,
  onFocusNode,
}: TerminalNodeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const [focused, setFocused] = useState(false);
  const [snapshot, setSnapshot] = useState<TerminalSnapshot>({
    status: 'idle',
    exitCode: null,
    error: null,
    sessionId: null,
  });

  const floorCwd = resolveFloorCwd(projectRoot, floor.workdir);
  const providerKind = node.provider?.kind ?? 'shell';
  const isAgy = providerKind === 'agy';
  const agyInfo = providers.find((provider) => provider.id === 'agy');
  const agyUnauthenticated =
    isAgy && agyInfo?.status.state === 'unauthenticated';

  const buildLaunchRequest = async () => {
    const providerId = providerKind === 'agy' ? 'agy' : 'shell';
    const spec = await resolveProviderLaunch(providerId, floorCwd);
    return toPtySpawnRequest(spec, floor.id, {
      nodeId: node.id,
      cols: 80,
      rows: 24,
    });
  };

  const buildLoginRequest = async () => {
    const spec = await resolveProviderLogin('agy', floorCwd);
    return toPtySpawnRequest(spec, floor.id, {
      nodeId: node.id,
      cols: 80,
      rows: 24,
    });
  };

  // Attach persistent xterm.js host and ensure PTY is running (survives culling/Lift/Dock).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const session = terminalSessions.getOrCreate(node.id, floor.id);
    container.appendChild(session.host);

    const unsubscribe = terminalSessions.subscribe(node.id, setSnapshot);
    const fitAndSchedule = () => {
      try {
        session.fitAddon.fit();
        terminalSessions.scheduleResize(
          node.id,
          session.terminal.cols,
          session.terminal.rows,
        );
      } catch {
        // Hidden/zero-sized container in initial layout or tests.
      }
    };

    fitAndSchedule();
    void terminalSessions.ensureStarted(node.id, floor.id, buildLaunchRequest);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(fitAndSchedule);
      observer.observe(container);
    }

    return () => {
      unsubscribe();
      observer?.disconnect();
      session.host.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, floor.id, floorCwd, providerKind]);

  const disposeWebglAddon = () => {
    if (webglAddonRef.current) {
      try {
        webglAddonRef.current.dispose();
      } catch {
        // Ignore disposal errors when WebGL context is already gone.
      }
      webglAddonRef.current = null;
    }
  };

  // Release WebGL context only on unmount or when switching node IDs (prevents thrash on zoom/focus).
  useEffect(() => {
    const currentNodeId = node.id;
    return () => {
      disposeWebglAddon();
      webglPool.release(currentNodeId);
    };
  }, [node.id]);

  // Manage WebGL LOD budget: acquire/update priority without recreating an already-active addon.
  useEffect(() => {
    const session = terminalSessions.get(node.id);
    if (!session || session.webglDisabled) {
      disposeWebglAddon();
      webglPool.release(node.id);
      return;
    }

    const priority = focused ? 2 : isLifted || isDocked ? 1 : 0;
    const acquired = webglPool.acquire(node.id, {
      isVisible,
      zoom,
      priority,
      onRevoke: disposeWebglAddon,
    });

    if (!acquired) {
      disposeWebglAddon();
      webglPool.release(node.id);
      return;
    }

    if (!webglAddonRef.current) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          session.webglDisabled = true;
          webglPool.notifyContextLoss(node.id);
          disposeWebglAddon();
        });
        (session.terminal as Terminal).loadAddon(addon);
        webglAddonRef.current = addon;
      } catch {
        session.webglDisabled = true;
        webglPool.notifyContextLoss(node.id);
        disposeWebglAddon();
      }
    }
  }, [node.id, isVisible, zoom, isLifted, isDocked, focused]);

  const handleStartAgyLogin = () => {
    void terminalSessions.restartWithRequest(
      node.id,
      floor.id,
      buildLoginRequest,
    );
  };

  const handleRestart = () => {
    void terminalSessions.restartWithRequest(
      node.id,
      floor.id,
      buildLaunchRequest,
    );
  };

  return (
    <div
      data-testid={`terminal-node-${node.id}`}
      data-terminal-input="true"
      onFocusCapture={() => {
        setFocused(true);
        onFocusNode?.(node.id);
      }}
      onBlurCapture={() => setFocused(false)}
      onPointerDown={() => {
        onFocusNode?.(node.id);
        terminalSessions.get(node.id)?.terminal.focus();
      }}
      className="flex h-full w-full flex-col bg-zinc-950"
    >
      {(isAgy || snapshot.status === 'error' || snapshot.status === 'exited') && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-900/60 px-2 py-1 text-[10px]">
          <div className="flex items-center gap-2">
            {isAgy && (
              <AgyStatusBadge
                providers={providers}
                loading={providersLoading}
                onRefresh={onRefreshProviders}
                tooltipSide="bottom"
              />
            )}
            {snapshot.status === 'error' && snapshot.error && (
              <span className="text-rose-300" role="alert">
                {snapshot.error}
              </span>
            )}
            {snapshot.status === 'exited' && (
              <span className="text-zinc-500">
                Encerrado (código {snapshot.exitCode ?? '?'})
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {agyUnauthenticated && (
              <button
                type="button"
                onClick={handleStartAgyLogin}
                className="rounded-md border border-white/15 bg-white/[0.06] px-2 py-0.5 font-medium text-zinc-100 transition hover:bg-white/[0.12]"
              >
                Fazer login (agy login)
              </button>
            )}
            {(snapshot.status === 'exited' || snapshot.status === 'error') && (
              <button
                type="button"
                onClick={handleRestart}
                className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-200 transition hover:bg-white/[0.08]"
              >
                Reiniciar
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className="min-h-0 flex-1 overflow-hidden p-1.5"
      />
    </div>
  );
}
