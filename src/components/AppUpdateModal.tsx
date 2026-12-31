import { useEffect } from 'react';
import {
  formatBytesMb,
  type AvailableUpdateHandle,
  type UpdateDownloadProgress,
} from '../lib/updaterClient';
import type { UpdaterStatus } from '../hooks/useAppUpdater';
import { CloseIcon, DownloadIcon } from './Icons';

interface AppUpdateModalProps {
  update: AvailableUpdateHandle;
  status: UpdaterStatus;
  progress: UpdateDownloadProgress | null;
  error: string | null;
  onClose: () => void;
  onInstall: () => void;
}

export function AppUpdateModal({
  update,
  status,
  progress,
  error,
  onClose,
  onInstall,
}: AppUpdateModalProps) {
  const isBusy = status === 'downloading' || status === 'installing';

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBusy, onClose]);

  const percent = progress?.percent ?? null;
  const progressLabel =
    status === 'installing'
      ? 'Instalando atualização e reiniciando...'
      : progress?.contentLength
        ? `${formatBytesMb(progress.downloadedBytes)} / ${formatBytesMb(progress.contentLength)}${percent !== null ? ` (${percent}%)` : ''}`
        : progress
          ? `Baixando... ${formatBytesMb(progress.downloadedBytes)}`
          : 'Preparando download...';

  return (
    <div
      data-testid="app-update-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-update-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/80 p-4 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-zinc-900 shadow-2xl shadow-black/60">
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
              <DownloadIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="app-update-modal-title"
                className="text-sm font-semibold text-zinc-100"
              >
                Atualização disponível
              </h2>
              <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                v{update.currentVersion} →{' '}
                <span className="text-emerald-300">v{update.version}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Fechar janela de atualização"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {update.body && update.body.trim().length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Notas da versão
              </p>
              <div className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/[0.07] bg-zinc-950/70 px-3 py-2.5 text-xs leading-relaxed text-zinc-300">
                {update.body.trim()}
              </div>
            </div>
          )}

          <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200/90">
            O workspace será salvo antes de instalar. Os terminais ativos serão
            encerrados enquanto o maestrinho reinicia na nova versão.
          </p>

          {isBusy && (
            <div className="space-y-1.5" data-testid="app-update-progress">
              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-300">
                <span>{progressLabel}</span>
                {percent !== null && (
                  <span className="font-mono tabular-nums text-emerald-300">
                    {percent}%
                  </span>
                )}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={`h-full rounded-full bg-emerald-400 transition-[width] duration-150 ${
                    percent === null && status === 'downloading'
                      ? 'animate-pulse'
                      : ''
                  }`}
                  style={{ width: `${percent ?? 35}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="app-update-error"
              className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="rounded-md border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            Agora não
          </button>
          <button
            type="button"
            data-testid="app-update-install-btn"
            onClick={onInstall}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-emerald-300"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            <span>
              {status === 'installing'
                ? 'Instalando...'
                : status === 'downloading'
                  ? 'Baixando...'
                  : error
                    ? 'Tentar novamente'
                    : 'Baixar e instalar'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
