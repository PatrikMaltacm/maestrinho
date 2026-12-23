import { useEffect, useId, useState } from 'react';
import { resolveFloorCwd } from '../lib/floorHelpers';
import type { Floor } from '../types/workspace';

interface RemoveFloorDialogProps {
  projectRoot: string;
  floor: Floor;
  isBusy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (floorId: string, force: boolean) => Promise<boolean>;
}

export function RemoveFloorDialog({
  projectRoot,
  floor,
  isBusy,
  error,
  onCancel,
  onConfirm,
}: RemoveFloorDialogProps) {
  const titleId = useId();
  const [force, setForce] = useState(false);
  const floorCwd = resolveFloorCwd(projectRoot, floor.workdir);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBusy, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!isBusy) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl"
      >
        <h2 id={titleId} className="text-base font-semibold text-zinc-50">
          Remover Floor “{floor.name}”?
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-zinc-300">
          Os terminais ativos deste Floor serão encerrados antes da remoção da
          Git worktree para evitar bloqueios de arquivo no Windows.
        </p>

        <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
          {floor.branch && (
            <div className="text-zinc-400">
              Branch: <code className="text-zinc-200">{floor.branch}</code>
            </div>
          )}
          <div className="mt-1 break-all font-mono text-[11px] text-zinc-400">
            {floorCwd}
          </div>
        </div>

        <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={force}
            onChange={(event) => setForce(event.target.checked)}
            className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-rose-500 focus:ring-2 focus:ring-rose-500/40"
          />
          <span>Forçar remoção (--force) mesmo com alterações pendentes</span>
        </label>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-500/50 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void onConfirm(floor.id, force)}
            disabled={isBusy}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-zinc-50 transition hover:bg-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-400 disabled:opacity-50"
          >
            {isBusy ? 'Removendo…' : 'Remover Floor'}
          </button>
        </div>
      </div>
    </div>
  );
}
