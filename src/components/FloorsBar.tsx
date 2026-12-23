import {
  getFloorWorktreeStatus,
  GROUND_FLOOR_ID,
  type FloorWorktreeStatus,
} from '../lib/floorHelpers';
import type { WorktreeInfo } from '../lib/floorsClient';
import type { Floor, Workspace } from '../types/workspace';

interface FloorsBarProps {
  workspace: Workspace;
  worktrees: WorktreeInfo[];
  isBusy: boolean;
  onSwitchProject: () => void;
  onSelectFloor: (floorId: string) => void;
  onOpenCreateFloor: () => void;
  onRequestRemoveFloor: (floorId: string) => void;
}

const STATUS_DOT: Record<FloorWorktreeStatus, { className: string; label: string }> = {
  ok: { className: 'bg-emerald-400', label: 'Ativo' },
  locked: { className: 'bg-amber-400', label: 'Travado' },
  prunable: { className: 'bg-rose-400', label: 'Prunable' },
  missing: { className: 'bg-rose-500', label: 'Ausente' },
  unknown: { className: 'bg-zinc-500', label: 'Sem Git' },
};

function isGroundFloor(floor: Floor): boolean {
  return floor.kind === 'ground' || floor.id === GROUND_FLOOR_ID;
}

export function FloorsBar({
  workspace,
  worktrees,
  isBusy,
  onSwitchProject,
  onSelectFloor,
  onOpenCreateFloor,
  onRequestRemoveFloor,
}: FloorsBarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-800/90 bg-zinc-900/90 px-4">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs font-bold text-emerald-400">
          M
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-zinc-100">
            {workspace.name}
          </div>
          <div
            className="max-w-[200px] truncate font-mono text-[11px] text-zinc-500"
            title={workspace.projectRoot}
          >
            {workspace.projectRoot}
          </div>
        </div>
        <button
          type="button"
          onClick={onSwitchProject}
          disabled={isBusy}
          className="ml-1 shrink-0 rounded-md border border-zinc-700/80 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/60 disabled:opacity-50"
        >
          Trocar projeto
        </button>
      </div>

      <nav
        aria-label="Floors do projeto"
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-2"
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

          return (
            <div
              key={floor.id}
              className={`group flex shrink-0 items-center rounded-md border text-xs transition ${
                active
                  ? 'border-emerald-500/50 bg-zinc-800 text-zinc-50'
                  : 'border-zinc-800 bg-zinc-950/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectFloor(floor.id)}
                aria-current={active ? 'page' : undefined}
                className="flex items-center gap-2 px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
              >
                <span
                  className={`h-2 w-2 rounded-full ${dot.className}`}
                  title={dot.label}
                  aria-label={dot.label}
                />
                <span className="font-medium">{floor.name}</span>
                {floor.branch && (
                  <span className="rounded bg-zinc-900/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    {floor.branch}
                  </span>
                )}
              </button>
              {removable && (
                <button
                  type="button"
                  onClick={() => onRequestRemoveFloor(floor.id)}
                  aria-label={`Remover floor ${floor.name}`}
                  title={`Remover ${floor.name}`}
                  className="mr-1 rounded px-1.5 py-0.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-300 focus:outline-none focus:ring-2 focus:ring-rose-500/60"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={onOpenCreateFloor}
        disabled={isBusy}
        className="shrink-0 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
      >
        + Novo Floor
      </button>
    </header>
  );
}
