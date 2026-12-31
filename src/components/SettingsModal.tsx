import { useEffect } from 'react';
import type { UpdaterStatus } from '../hooks/useAppUpdater';
import {
  formatBytesMb,
  type AvailableUpdateHandle,
  type UpdateDownloadProgress,
} from '../lib/updaterClient';
import { CloseIcon, DownloadIcon, RefreshIcon, SettingsIcon } from './Icons';

export interface SettingsUpdaterProps {
  status: UpdaterStatus;
  currentVersion: string | null;
  availableUpdate: AvailableUpdateHandle | null;
  progress: UpdateDownloadProgress | null;
  error: string | null;
  onCheckNow: () => void;
  onInstallUpdate: () => void;
}

interface SettingsModalProps {
  appName: string;
  activeProject: { name: string; projectRoot: string } | null;
  updater: SettingsUpdaterProps;
  onClose: () => void;
}

export function SettingsModal({
  appName,
  activeProject,
  updater,
  onClose,
}: SettingsModalProps) {
  const isInstalling =
    updater.status === 'downloading' || updater.status === 'installing';
  const isChecking = updater.status === 'checking';
  const percent = updater.progress?.percent ?? null;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isInstalling) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isInstalling, onClose]);

  const progressLabel =
    updater.status === 'installing'
      ? 'Instalando atualização e reiniciando...'
      : updater.progress?.contentLength
        ? `${formatBytesMb(updater.progress.downloadedBytes)} / ${formatBytesMb(updater.progress.contentLength)}${percent !== null ? ` (${percent}%)` : ''}`
        : updater.progress
          ? `Baixando... ${formatBytesMb(updater.progress.downloadedBytes)}`
          : 'Preparando download...';

  return (
    <div
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/80 p-4 backdrop-blur-xs"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isInstalling) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-white/10 bg-zinc-900 shadow-2xl shadow-black/60">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-zinc-200">
              <SettingsIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="settings-modal-title"
                className="text-sm font-semibold text-zinc-100"
              >
                Configurações
              </h2>
              <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                {appName}
                {updater.currentVersion ? ` · v${updater.currentVersion}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="settings-close-btn"
            onClick={onClose}
            disabled={isInstalling}
            aria-label="Fechar configurações"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-5 px-5 py-4">
          {/* Updates section */}
          <section className="space-y-3" aria-labelledby="settings-updates-heading">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3
                  id="settings-updates-heading"
                  className="text-xs font-semibold text-zinc-100"
                >
                  Atualizações
                </h3>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  Versão instalada:{' '}
                  <span className="font-mono text-zinc-200">
                    {updater.currentVersion
                      ? `v${updater.currentVersion}`
                      : '—'}
                  </span>
                </p>
              </div>

              <button
                type="button"
                data-testid="settings-check-updates-btn"
                onClick={updater.onCheckNow}
                disabled={isChecking || isInstalling}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09] hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <RefreshIcon
                  className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`}
                />
                <span>
                  {isChecking ? 'Verificando...' : 'Verificar atualizações'}
                </span>
              </button>
            </div>

            {updater.status === 'upToDate' && !updater.availableUpdate && (
              <div
                data-testid="settings-up-to-date"
                className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
              >
                Você já está na versão mais recente.
              </div>
            )}

            {updater.status === 'error' && updater.error && !updater.availableUpdate && (
              <div
                role="alert"
                data-testid="settings-update-error"
                className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {updater.error}
              </div>
            )}

            {updater.availableUpdate && (
              <div
                data-testid="settings-update-available"
                className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-emerald-200">
                      Nova versão disponível
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-zinc-300">
                      v{updater.availableUpdate.currentVersion} →{' '}
                      <span className="text-emerald-300">
                        v{updater.availableUpdate.version}
                      </span>
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                    v{updater.availableUpdate.version}
                  </span>
                </div>

                {updater.availableUpdate.body &&
                  updater.availableUpdate.body.trim().length > 0 && (
                    <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md border border-white/[0.07] bg-zinc-950/70 px-3 py-2 text-[11px] leading-relaxed text-zinc-300">
                      {updater.availableUpdate.body.trim()}
                    </div>
                  )}

                <p className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200/90">
                  O workspace será salvo antes de instalar. Os terminais ativos
                  serão encerrados enquanto o {appName} reinicia na nova versão.
                </p>

                {isInstalling && (
                  <div className="space-y-1.5" data-testid="settings-update-progress">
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
                          percent === null && updater.status === 'downloading'
                            ? 'animate-pulse'
                            : ''
                        }`}
                        style={{ width: `${percent ?? 35}%` }}
                      />
                    </div>
                  </div>
                )}

                {updater.status === 'error' && updater.error && (
                  <div
                    role="alert"
                    data-testid="settings-update-error"
                    className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
                  >
                    {updater.error}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="settings-install-update-btn"
                    onClick={updater.onInstallUpdate}
                    disabled={isInstalling}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-emerald-300"
                  >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    <span>
                      {updater.status === 'installing'
                        ? 'Instalando...'
                        : updater.status === 'downloading'
                          ? 'Baixando...'
                          : updater.status === 'error'
                            ? 'Tentar novamente'
                            : 'Baixar e instalar'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </section>

          <hr className="border-white/[0.06]" />

          {/* About section */}
          <section className="space-y-2" aria-labelledby="settings-about-heading">
            <h3
              id="settings-about-heading"
              className="text-xs font-semibold text-zinc-100"
            >
              Sobre
            </h3>
            <dl className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.07] bg-zinc-950/50 text-xs">
              <div className="flex items-center justify-between gap-4 px-3 py-2">
                <dt className="text-zinc-500">Aplicação</dt>
                <dd className="font-medium text-zinc-200">{appName}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-3 py-2">
                <dt className="text-zinc-500">Versão</dt>
                <dd className="font-mono text-zinc-200">
                  {updater.currentVersion ? `v${updater.currentVersion}` : '—'}
                </dd>
              </div>
              {activeProject && (
                <div className="flex items-center justify-between gap-4 px-3 py-2">
                  <dt className="shrink-0 text-zinc-500">Projeto ativo</dt>
                  <dd
                    className="min-w-0 truncate text-right font-mono text-[11px] text-zinc-300"
                    title={activeProject.projectRoot}
                  >
                    {activeProject.name} · {activeProject.projectRoot}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-4 px-3 py-2">
                <dt className="shrink-0 text-zinc-500">Canal</dt>
                <dd className="text-right text-[11px] text-zinc-400">
                  GitHub Releases · assinatura Ed25519
                </dd>
              </div>
            </dl>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-white/[0.07] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isInstalling}
            className="rounded-md border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
