interface EmptyWorkspaceViewProps {
  appName: string;
  isBusy: boolean;
  error: string | null;
  onOpenProject: () => void;
  onDismissError: () => void;
}

export function EmptyWorkspaceView({
  appName,
  isBusy,
  error,
  onOpenProject,
  onDismissError,
}: EmptyWorkspaceViewProps) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-6 text-zinc-100">
      <div className="w-full max-w-md rounded-xl border border-zinc-800/90 bg-zinc-900/75 p-8 shadow-2xl shadow-black/40">
        <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-lg font-bold text-emerald-400">
          M
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
          {appName}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-400">
          Selecione uma pasta de projeto local para abrir ou inicializar o
          workspace em <code className="text-zinc-200">.maestrinho/</code>.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start justify-between gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={onDismissError}
              className="shrink-0 text-rose-300 transition hover:text-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-400"
              aria-label="Dispensar erro"
            >
              ×
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenProject}
          disabled={isBusy}
          className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 focus:ring-offset-2 focus:ring-offset-zinc-900 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isBusy ? 'Abrindo projeto…' : 'Selecionar pasta do projeto'}
        </button>
      </div>
    </main>
  );
}
