import { useState } from 'react';
import {
  getFloorWorktreeStatus,
  GROUND_FLOOR_ID,
  type FloorWorktreeStatus,
} from '../lib/floorHelpers';
import type { WorktreeInfo } from '../lib/floorsClient';
import type { Floor, Workspace } from '../types/workspace';
import { IconTooltip } from './IconTooltip';
import {
  BranchIcon,
  CloseIcon,
  MergeIcon,
  PlusIcon,
  SidebarToggleIcon,
} from './Icons';

const STORAGE_KEY = 'maestrinho.floorsSidebar.collapsed';

interface FloorsSidebarProps {
  workspace: Workspace;
  worktrees: WorktreeInfo[];
  isBusy: boolean;
  onSelectFloor: (floorId: string) => void;
  onOpenCreateFloor: () => void;
  onRequestRemoveFloor: (floorId: string) => void;
  onRequestLandFloor?: (floorId: string) => void;
}

const STATUS_DOT: Record<
  FloorWorktreeStatus,
  { className: string; label: string }
> = {
  ok: { className: 'bg-emerald-400/90', label: 'Ativo' },
  locked: { className: 'bg-amber-400/90', label: 'Travado' },
  prunable: { className: 'bg-rose-400/90', label: 'Prunable' },
  missing: { className: 'bg-rose-500/90', label: 'Ausente' },
  unknown: { className: 'bg-zinc-600', label: 'Sem Git' },
};

function isGroundFloor(floor: Floor): boolean {
  return floor.kind === 'ground' || floor.id === GROUND_FLOOR_ID;
}

function readInitialCollapsed(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'false') {
      return false;
    }
    if (raw === 'true') {
      return true;
    }
  } catch {
    // localStorage may be unavailable in restricted contexts.
  }
  return true;
}

function persistCollapsed(value: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // Ignore storage quota or security errors.
  }
}

export function FloorsSidebar({
  workspace,
  worktrees,
  isBusy,
  onSelectFloor,
  onOpenCreateFloor,
  onRequestRemoveFloor,
  onRequestLandFloor,
}: FloorsSidebarProps) {
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      persistCollapsed(next);
      return next;
    });
  };

  return (
    <aside
      data-testid="floors-sidebar"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={`relative z-30 flex h-full shrink-0 flex-col border-l border-white/[0.07] bg-zinc-950/95 transition-[width] duration-150 ${
        collapsed ? 'w-12' : 'w-56'
      }`}
    >
      {/* Header */}
      <div
        className={`flex h-12 shrink-0 items-center border-b border-white/[0.06] ${
          collapsed ? 'justify-center px-1.5' : 'justify-between gap-2 px-3'
        }`}
      >
        {!collapsed && (
          <div className="min-w-0 text-xs font-medium text-zinc-200">
            Floors
          </div>
        )}

        <IconTooltip
          label={collapsed ? 'Expandir Floors' : 'Minimizar Floors'}
          side={collapsed ? 'left' : 'bottom'}
        >
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expandir Floors' : 'Minimizar Floors'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expandir Floors' : 'Minimizar Floors'}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <SidebarToggleIcon className="h-3.5 w-3.5 scale-x-[-1]" />
          </button>
        </IconTooltip>
      </div>

      {/* Floors list */}
      <div className="flex min-h-0 flex-1 flex-col py-2">
        <nav
          aria-label="Floors do projeto"
          className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${
            collapsed ? 'items-center px-1.5' : 'px-2'
          }`}
        >
          {workspace.floors.map((floor) => {
            const active = floor.id === workspace.activeFloorId;
            const status = getFloorWorktreeStatus(
              floor,
              workspace.projectRoot,
              worktrees,
            );
            const dot = STATUS_DOT[status];
            const removable = !isGroundFloor(floor);
            const floorTooltip = floor.branch
              ? `${floor.name} · ${floor.branch} (${dot.label})`
              : `${floor.name} (${dot.label})`;

            if (collapsed) {
              return (
                <IconTooltip key={floor.id} label={floorTooltip} side="left">
                  <button
                    type="button"
                    onClick={() => onSelectFloor(floor.id)}
                    aria-label={floor.name}
                    aria-current={active ? 'page' : undefined}
                    title={floorTooltip}
                    className={`relative flex h-8 w-8 items-center justify-center rounded-md text-[11px] font-medium transition focus:outline-none focus:ring-1 focus:ring-white/20 ${
                      active
                        ? 'border border-white/10 bg-white/[0.08] text-zinc-100'
                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <span>{floor.name.slice(0, 1).toUpperCase()}</span>
                    <span
                      aria-hidden="true"
                      className={`absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full ${dot.className}`}
                    />
                  </button>
                </IconTooltip>
              );
            }

            return (
              <div
                key={floor.id}
                className={`group flex items-center justify-between rounded-md border text-xs transition ${
                  active
                    ? 'border-white/10 bg-white/[0.06] text-zinc-100'
                    : 'border-transparent text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectFloor(floor.id)}
                  aria-current={active ? 'page' : undefined}
                  title={floorTooltip}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus:outline-none focus:ring-1 focus:ring-white/20"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot.className}`}
                    aria-label={dot.label}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium leading-tight">
                      {floor.name}
                    </span>
                    {floor.branch && (
                      <span className="mt-0.5 flex items-center gap-1 truncate font-mono text-[10px] text-zinc-500">
                        <BranchIcon className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{floor.branch}</span>
                      </span>
                    )}
                  </span>
                </button>

                {removable && (
                  <div className="mr-1 flex shrink-0 items-center gap-0.5">
                    {onRequestLandFloor && (
                      <IconTooltip label="Land Floor" side="left">
                        <button
                          type="button"
                          onClick={() => onRequestLandFloor(floor.id)}
                          aria-label={`Land floor ${floor.name}`}
                          title={`Land Floor ${floor.name}`}
                          className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-70 transition hover:bg-white/[0.06] hover:text-emerald-300 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-1 focus:ring-white/20"
                        >
                          <MergeIcon className="h-3 w-3" />
                        </button>
                      </IconTooltip>
                    )}
                    <IconTooltip label="Remover Floor" side="left">
                      <button
                        type="button"
                        onClick={() => onRequestRemoveFloor(floor.id)}
                        aria-label={`Remover floor ${floor.name}`}
                        title={`Remover ${floor.name}`}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-70 transition hover:bg-white/[0.06] hover:text-rose-300 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-1 focus:ring-white/20"
                      >
                        <CloseIcon className="h-3 w-3" />
                      </button>
                    </IconTooltip>
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Create Floor footer */}
      <div
        className={`shrink-0 border-t border-white/[0.06] ${
          collapsed ? 'flex justify-center p-2' : 'p-2'
        }`}
      >
        {collapsed ? (
          <IconTooltip label="Novo Floor" side="left">
            <button
              type="button"
              onClick={onOpenCreateFloor}
              disabled={isBusy}
              aria-label="Novo Floor"
              title="Novo Floor"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-zinc-200 transition hover:bg-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
            >
              <PlusIcon />
            </button>
          </IconTooltip>
        ) : (
          <button
            type="button"
            onClick={onOpenCreateFloor}
            disabled={isBusy}
            aria-label="Novo Floor"
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
          >
            <PlusIcon className="h-3 w-3" />
            <span>Novo Floor</span>
          </button>
        )}
      </div>
    </aside>
  );
}
