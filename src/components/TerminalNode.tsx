import { useEffect, useRef, useState } from 'react';
import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { resolveFloorCwd } from '../lib/floorHelpers';
import {
  getProviderDescriptor,
  getProviderIdForKind,
  resolveProviderLaunch,
  resolveProviderLogin,
  toPtySpawnRequest,
  type ProviderInfo,
} from '../lib/providersClient';
import {
  clearSessionScrollback,
  listAgyConversations,
  readSessionScrollback,
} from '../lib/sessionsClient';
import {
  terminalSessions,
  type TerminalSnapshot,
} from '../lib/terminalSessions';
import { computeTerminalDimensions } from '../lib/terminalSizing';
import { webglPool } from '../lib/webglPool';
import { useAppStore } from '../store/useAppStore';
import type { CanvasNode, Floor } from '../types/workspace';
import { AgyStatusBadge } from './AgyStatusBadge';
import { IconTooltip } from './IconTooltip';
import { ProviderIcon } from './Icons';

const AGY_DETECT_DELAYS_MS = [2000, 5000, 10000] as const;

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
  onUpdateNodeMetadata?: (
    nodeId: string,
    patch: Record<string, string | null>,
  ) => void;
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
  onUpdateNodeMetadata,
}: TerminalNodeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const lastSizePxRef = useRef<{ width: number; height: number } | null>(null);
  const mountedRef = useRef(true);
  const resetEpochRef = useRef(0);
  const pollTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const savedResumeIdRef = useRef<string | null>(
    node.metadata.providerSessionId?.trim() || null,
  );
  const originProjectRootRef = useRef(projectRoot);
  const originNodeIdRef = useRef(node.id);
  const [focused, setFocused] = useState(false);
  const [snapshot, setSnapshot] = useState<TerminalSnapshot>({
    status: 'idle',
    exitCode: null,
    error: null,
    sessionId: null,
  });

  useEffect(() => {
    savedResumeIdRef.current = node.metadata.providerSessionId?.trim() || null;
  }, [node.metadata.providerSessionId]);

  useEffect(() => {
    originProjectRootRef.current = projectRoot;
    originNodeIdRef.current = node.id;
  }, [projectRoot, node.id]);

  const floorCwd = resolveFloorCwd(projectRoot, floor.workdir);
  const providerKind = node.provider?.kind ?? 'shell';
  const providerId =
    node.metadata.providerId?.trim() || getProviderIdForKind(providerKind);
  const providerDescriptor = getProviderDescriptor(providerKind);
  const providerInfo = providers.find((provider) => provider.id === providerId);
  const isAgy = providerId === 'agy';
  const isAgentProvider =
    providerKind !== 'shell' && providerKind !== 'custom';
  const providerLabel =
    providerInfo?.label ?? node.provider?.label ?? providerDescriptor.label;
  const providerUnauthenticated = Boolean(
    providerInfo?.supportsLogin &&
      providerInfo.status.state === 'unauthenticated',
  );
  const providerNotInstalled =
    isAgentProvider && providerInfo?.status.state === 'notInstalled';

  const statusMeta = (() => {
    if (!providerInfo) {
      return {
        label: providersLoading ? `${providerLabel}: verificando` : `${providerLabel}: status desconhecido`,
        dotClass: providersLoading ? 'bg-zinc-500 animate-pulse' : 'bg-zinc-600',
      };
    }
    switch (providerInfo.status.state) {
      case 'authenticated':
        return { label: `${providerLabel}: Logado`, dotClass: 'bg-emerald-400' };
      case 'unauthenticated':
        return { label: `${providerLabel}: Deslogado`, dotClass: 'bg-amber-400' };
      case 'notInstalled':
        return { label: `${providerLabel}: Não instalado`, dotClass: 'bg-rose-400' };
      case 'timeout':
        return { label: `${providerLabel}: Timeout`, dotClass: 'bg-amber-400' };
      case 'error':
        return { label: `${providerLabel}: Erro`, dotClass: 'bg-rose-400' };
      case 'notRequired':
        return { label: `${providerLabel}: Pronto`, dotClass: 'bg-emerald-400/80' };
    }
  })();

  const measureInitialSize = () => {
    const container = containerRef.current;
    const dims = container ? computeTerminalDimensions(container) : null;
    if (dims) {
      return dims;
    }
    const existing = terminalSessions.get(node.id);
    if (existing && existing.terminal.cols > 0 && existing.terminal.rows > 0) {
      return { cols: existing.terminal.cols, rows: existing.terminal.rows };
    }
    return { cols: 80, rows: 24 };
  };

  const clearPollTimers = () => {
    for (const timer of pollTimersRef.current) {
      clearTimeout(timer);
    }
    pollTimersRef.current = [];
  };

  const updateMetadata = (patch: Record<string, string | null>) => {
    if (onUpdateNodeMetadata) {
      onUpdateNodeMetadata(node.id, patch);
      return;
    }
    const workspace = useAppStore.getState().workspace;
    if (workspace && workspace.projectRoot === projectRoot) {
      useAppStore.getState().updateCanvasNodeMetadata(node.id, patch);
    }
  };

  const collectOtherUsedSessionIds = (): Set<string> => {
    const used = new Set<string>();
    const workspace = useAppStore.getState().workspace;
    if (!workspace || workspace.projectRoot !== projectRoot) {
      return used;
    }
    for (const f of workspace.floors) {
      for (const candidate of f.nodes) {
        if (candidate.id === node.id) {
          continue;
        }
        const sid = candidate.metadata.providerSessionId?.trim().toLowerCase();
        if (sid) {
          used.add(sid);
        }
      }
    }
    return used;
  };

  const scheduleAgyConversationDetection = (
    beforeIds: Set<string>,
    expectedEpoch: number,
  ) => {
    clearPollTimers();
    const expectedRoot = projectRoot;
    const expectedNodeId = node.id;

    for (const delayMs of AGY_DETECT_DELAYS_MS) {
      const timer = setTimeout(() => {
        if (
          !mountedRef.current ||
          resetEpochRef.current !== expectedEpoch ||
          originProjectRootRef.current !== expectedRoot ||
          originNodeIdRef.current !== expectedNodeId ||
          savedResumeIdRef.current
        ) {
          return;
        }

        const ws = useAppStore.getState().workspace;
        if (ws && ws.projectRoot !== expectedRoot) {
          clearPollTimers();
          return;
        }

        void listAgyConversations()
          .then((ids) => {
            if (
              !mountedRef.current ||
              resetEpochRef.current !== expectedEpoch ||
              originProjectRootRef.current !== expectedRoot ||
              originNodeIdRef.current !== expectedNodeId ||
              savedResumeIdRef.current
            ) {
              return;
            }
            const latestWs = useAppStore.getState().workspace;
            if (latestWs && latestWs.projectRoot !== expectedRoot) {
              clearPollTimers();
              return;
            }
            if (latestWs) {
              const stillExists = latestWs.floors.some((f) =>
                f.nodes.some((n) => n.id === expectedNodeId),
              );
              if (!stillExists) {
                clearPollTimers();
                return;
              }
            }

            const otherIds = collectOtherUsedSessionIds();
            const uniqueNew = new Set<string>();
            for (const rawId of ids) {
              const normalized = rawId.trim().toLowerCase();
              if (
                normalized &&
                !beforeIds.has(normalized) &&
                !otherIds.has(normalized)
              ) {
                uniqueNew.add(normalized);
              }
            }

            if (uniqueNew.size === 1) {
              const detectedId = [...uniqueNew][0]!;
              savedResumeIdRef.current = detectedId;
              clearPollTimers();
              updateMetadata({ providerSessionId: detectedId });
            }
          })
          .catch(() => {
            // Silently ignore transient CLI listing failures; next poll may succeed.
          });
      }, delayMs);
      pollTimersRef.current.push(timer);
    }
  };

  const buildLaunchRequest = async (resumeSessionId: string | null) => {
    const epoch = resetEpochRef.current;
    let beforeSnapshot: Set<string> | null = null;
    if (isAgy && !resumeSessionId) {
      try {
        const currentIds = await listAgyConversations();
        beforeSnapshot = new Set(
          currentIds.map((id) => id.trim().toLowerCase()).filter(Boolean),
        );
      } catch {
        beforeSnapshot = null;
      }
    }

    const launchOptions = resumeSessionId ? { resumeSessionId } : undefined;
    const spec = await resolveProviderLaunch(providerId, floorCwd, launchOptions);
    const size = measureInitialSize();

    if (
      beforeSnapshot !== null &&
      isAgy &&
      !resumeSessionId &&
      mountedRef.current &&
      resetEpochRef.current === epoch &&
      originProjectRootRef.current === projectRoot &&
      originNodeIdRef.current === node.id
    ) {
      scheduleAgyConversationDetection(beforeSnapshot, epoch);
    }

    return toPtySpawnRequest(spec, floor.id, {
      nodeId: node.id,
      roleId: node.roleId ?? null,
      projectRoot,
      cols: size.cols,
      rows: size.rows,
    });
  };

  const buildLoginRequest = async () => {
    const spec = await resolveProviderLogin(providerId, floorCwd);
    const size = measureInitialSize();
    return toPtySpawnRequest(spec, floor.id, {
      nodeId: node.id,
      roleId: node.roleId ?? null,
      projectRoot,
      cols: size.cols,
      rows: size.rows,
    });
  };

  // Attach persistent xterm.js host and ensure PTY is running (survives culling/Lift/Dock).
  useEffect(() => {
    mountedRef.current = true;
    originProjectRootRef.current = projectRoot;
    originNodeIdRef.current = node.id;
    savedResumeIdRef.current = node.metadata.providerSessionId?.trim() || null;
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const session = terminalSessions.attach(node.id, floor.id, container);
    const unsubscribe = terminalSessions.subscribe(node.id, setSnapshot);

    const syncDimensions = (immediate: boolean) => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width <= 0 || height <= 0) {
        return;
      }
      const prev = lastSizePxRef.current;
      if (!immediate && prev && prev.width === width && prev.height === height) {
        return;
      }
      lastSizePxRef.current = { width, height };
      const dims = computeTerminalDimensions(container);
      if (!dims) {
        return;
      }
      terminalSessions.applyResize(node.id, dims.cols, dims.rows, {
        immediate,
      });
    };

    const initialResumeId = isAgentProvider ? savedResumeIdRef.current : null;
    syncDimensions(true);
    void terminalSessions.ensureStarted(
      node.id,
      floor.id,
      () => buildLaunchRequest(initialResumeId),
      {
        loadScrollback: () => readSessionScrollback(projectRoot, node.id),
        ...(initialResumeId
          ? {
              resume: {
                hasResumeSessionId: true,
                onClearResumeSessionId: () => {
                  savedResumeIdRef.current = null;
                  updateMetadata({ providerSessionId: null });
                },
                buildFreshRequest: () => buildLaunchRequest(null),
              },
            }
          : {}),
      },
    );

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => syncDimensions(false));
      observer.observe(container);
    }

    return () => {
      mountedRef.current = false;
      clearPollTimers();
      unsubscribe();
      observer?.disconnect();
      session.host.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, floor.id, floorCwd, providerKind, providerId]);

  // Fit immediately after entering/leaving Lift or Dock overlays.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width <= 0 || height <= 0) {
        return;
      }
      lastSizePxRef.current = { width, height };
      const dims = computeTerminalDimensions(container);
      if (dims) {
        terminalSessions.applyResize(node.id, dims.cols, dims.rows, {
          immediate: true,
        });
      }
      const addon = webglAddonRef.current as
        | (WebglAddon & { clearTextureAtlas?: () => void })
        | null;
      addon?.clearTextureAtlas?.();
      const session = terminalSessions.get(node.id);
      if (session?.opened && session.terminal.rows > 0) {
        try {
          session.terminal.refresh(0, Math.max(0, session.terminal.rows - 1));
        } catch {
          // Ignore refresh errors while disposing.
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [node.id, isLifted, isDocked]);

  // Refresh painted rows when canvas zoom changes without altering cols/rows.
  useEffect(() => {
    const session = terminalSessions.get(node.id);
    if (session?.opened && session.terminal.rows > 0) {
      try {
        session.terminal.refresh(0, Math.max(0, session.terminal.rows - 1));
      } catch {
        // Ignore refresh errors while disposing.
      }
    }
  }, [node.id, zoom]);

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

  // Use WebGL only in unscaled Lift mode (zoom 100%) to prevent WebView2 glyph atlas
  // corruption under CSS `transform: scale(zoom)` on the spatial canvas.
  useEffect(() => {
    const session = terminalSessions.get(node.id);
    if (!session || !session.opened || session.webglDisabled || !isLifted) {
      disposeWebglAddon();
      webglPool.release(node.id);
      return;
    }

    const priority = focused ? 2 : 1;
    const acquired = webglPool.acquire(node.id, {
      isVisible,
      zoom: 1,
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
  }, [node.id, isVisible, isLifted, focused]);

  const handleStartLogin = () => {
    resetEpochRef.current += 1;
    clearPollTimers();
    void terminalSessions.restartWithRequest(
      node.id,
      floor.id,
      buildLoginRequest,
    );
  };

  const handleRestart = () => {
    const resumeId = isAgentProvider ? savedResumeIdRef.current : null;
    resetEpochRef.current += 1;
    clearPollTimers();
    void terminalSessions.restartWithRequest(
      node.id,
      floor.id,
      () => buildLaunchRequest(resumeId),
      resumeId
        ? {
            resume: {
              hasResumeSessionId: true,
              onClearResumeSessionId: () => {
                savedResumeIdRef.current = null;
                updateMetadata({ providerSessionId: null });
              },
              buildFreshRequest: () => buildLaunchRequest(null),
            },
          }
        : undefined,
    );
  };

  const handleNewConversation = () => {
    resetEpochRef.current += 1;
    clearPollTimers();
    savedResumeIdRef.current = null;
    void terminalSessions.resetSession(node.id, floor.id, {
      clearScrollback: () => clearSessionScrollback(projectRoot, node.id),
      onClearResumeSessionId: () =>
        updateMetadata({ providerSessionId: null }),
      buildRequest: () => buildLaunchRequest(null),
    });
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
      {(isAgentProvider ||
        providerNotInstalled ||
        snapshot.status === 'error' ||
        snapshot.status === 'exited') && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-900/60 px-2 py-1 text-[10px]">
          <div className="flex items-center gap-2">
            {isAgy ? (
              <AgyStatusBadge
                providers={providers}
                loading={providersLoading}
                onRefresh={onRefreshProviders}
                tooltipSide="bottom"
              />
            ) : isAgentProvider ? (
              <IconTooltip label={`${statusMeta.label} · atualizar`} side="bottom">
                <button
                  type="button"
                  data-testid={`provider-status-${providerId}`}
                  onClick={onRefreshProviders}
                  disabled={providersLoading}
                  aria-label={`${statusMeta.label}. Atualizar status`}
                  className="inline-flex h-6 items-center gap-1.5 rounded-md px-1 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-40"
                >
                  <ProviderIcon kind={providerKind} className="h-3 w-3 shrink-0" />
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`}
                  />
                  <span className="truncate">{statusMeta.label}</span>
                </button>
              </IconTooltip>
            ) : null}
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
            {isAgentProvider && (
              <button
                type="button"
                data-testid={`new-conversation-${node.id}`}
                onClick={handleNewConversation}
                className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-zinc-200 transition hover:bg-white/[0.08]"
              >
                Nova conversa
              </button>
            )}
            {providerUnauthenticated && (
              <button
                type="button"
                onClick={handleStartLogin}
                className="rounded-md border border-white/15 bg-white/[0.06] px-2 py-0.5 font-medium text-zinc-100 transition hover:bg-white/[0.12]"
              >
                {isAgy ? 'Fazer login (agy login)' : `Fazer login (${providerId})`}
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
