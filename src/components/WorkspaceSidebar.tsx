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
  FolderSwitchIcon,
  PlusIcon,
  SidebarToggleIcon,
} from './Icons';

interface WorkspaceSidebarProps {
  workspace: Workspace;
  worktrees: WorktreeInfo[];
  isBusy: boolean;
  onSwitchProject: () => void;
  onSelectFloor: (floorId: string) => void;
  onOpenCreateFloor: () => void;
  onRequestRemoveFloor: (floorId: string) => void;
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

export function WorkspaceSidebar({
  workspace,
  worktrees,
  isBusy,
  onSwitchProject,
  onSelectFloor,
  onOpenCreateFloor,
  onRequestRemoveFloor,
}: WorkspaceSidebarProps) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside
      data-testid="workspace-sidebar"
      data-collapsed={collapsed ? 'true' : 'false'}
      className={`relative z-30 flex h-full shrink-0 flex-col border-r border-white/[0.07] bg-zinc-950/95 transition-[width] duration-150 ${
        collapsed ? 'w-12' : 'w-56'
      }`}
    >
      {/* Project header */}
      <div
        className={`flex h-12 shrink-0 items-center border-b border-white/[0.06] ${
          collapsed ? 'justify-center px-1.5' : 'justify-between gap-2 px-3'
        }`}
      >
        {!collapsed && (
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-[11px] font-semibold text-zinc-200">
              M
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-zinc-100">
                {workspace.name}
              </div>
              <div
                className="truncate font-mono text-[10px] text-zinc-500"
                title={workspace.projectRoot}
              >
                {workspace.projectRoot}
              </div>
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          {!collapsed && (
            <IconTooltip label="Trocar projeto" side="bottom">
              <button
                type="button"
                onClick={onSwitchProject}
                disabled={isBusy}
                aria-label="Trocar projeto"
                title="Trocar projeto"
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
              >
                <FolderSwitchIcon />
              </button>
            </IconTooltip>
          )}
          <IconTooltip
            label={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
            side={collapsed ? 'right' : 'bottom'}
          >
            <button
              type="button"
              onClick={() => setCollapsed((value) => !value)}
              aria-label={
                collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'
              }
              aria-expanded={!collapsed}
              title={
                collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'
              }
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              <SidebarToggleIcon />
            </button>
          </IconTooltip>
        </div>
      </div>

      {/* Switch project action when collapsed */}
      {collapsed && (
        <div className="flex justify-center border-b border-white/[0.06] py-2">
          <IconTooltip label="Trocar projeto" side="right">
            <button
              type="button"
              onClick={onSwitchProject}
              disabled={isBusy}
              aria-label="Trocar projeto"
              title="Trocar projeto"
              className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
            >
              <FolderSwitchIcon />
            </button>
          </IconTooltip>
        </div>
      )}

      {/* Floors list */}
      <div className="flex min-h-0 flex-1 flex-col py-2">
        {!collapsed && (
          <div className="px-3 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            Floors
          </div>
        )}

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
                <IconTooltip key={floor.id} label={floorTooltip} side="right">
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
                  <IconTooltip label="Remover Floor" side="right">
                    <button
                      type="button"
                      onClick={() => onRequestRemoveFloor(floor.id)}
                      aria-label={`Remover floor ${floor.name}`}
                      title={`Remover ${floor.name}`}
                      className="mr-1 flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-70 transition hover:bg-white/[0.06] hover:text-rose-300 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-1 focus:ring-white/20"
                    >
                      <CloseIcon className="h-3 w-3" />
                    </button>
                  </IconTooltip>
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
          <IconTooltip label="Novo Floor" side="right">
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
