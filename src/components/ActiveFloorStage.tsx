import { resolveFloorCwd } from '../lib/floorHelpers';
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
  const activeCwd = resolveFloorCwd(projectRoot, floor.workdir);

  return (
    <main
      className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-zinc-950 p-6"
      style={{
        backgroundImage:
          'radial-gradient(rgba(63, 63, 70, 0.45) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
    >
      {error && (
        <div
          role="alert"
          className="absolute top-4 right-4 left-4 mx-auto flex max-w-xl items-start justify-between gap-3 rounded-lg border border-rose-500/40 bg-zinc-900/95 px-3.5 py-2.5 text-xs text-rose-200 shadow-lg"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dispensar erro"
            className="shrink-0 text-rose-300 transition hover:text-rose-100 focus:outline-none"
          >
            ×
          </button>
        </div>
      )}

      <section
        aria-label="Floor ativo"
        className="w-full max-w-xl rounded-xl border border-zinc-800/90 bg-zinc-900/85 p-6 shadow-2xl shadow-black/40 backdrop-blur-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold text-zinc-100">
              {floor.name}
            </h1>
            <span className="rounded-full border border-zinc-700 bg-zinc-950/70 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
              {floor.kind === 'ground' ? 'Ground Floor' : 'Worktree'}
            </span>
          </div>
          {floor.branch && (
            <code className="rounded bg-emerald-500/10 px-2 py-0.5 font-mono text-xs text-emerald-300">
              {floor.branch}
            </code>
          )}
        </div>

        <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/80 px-3.5 py-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
            cwd ativo dos CLIs
          </div>
          <div
            data-testid="active-floor-cwd"
            className="mt-1 select-all break-all font-mono text-xs text-zinc-200"
          >
            {activeCwd}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-400">
          <div className="flex items-center gap-4 font-mono">
            <span>
              câmera: ({floor.camera.x}, {floor.camera.y}) @ {floor.camera.zoom}x
            </span>
            <span>nós: {floor.nodes.length}</span>
            <span>cabos: {floor.edges.length}</span>
          </div>
          <span className="text-zinc-500">
            Área reservada para o Canvas 2D (#15)
          </span>
        </div>
      </section>
    </main>
  );
}
