import { useState } from 'react';
import type { UpdaterStatus } from '../hooks/useAppUpdater';
import type { ProjectEntry } from '../lib/projectsClient';
import { IconTooltip } from './IconTooltip';
import {
  CloseIcon,
  DownloadIcon,
  PlusIcon,
  RefreshIcon,
  SidebarToggleIcon,
} from './Icons';

export interface WorkspaceSidebarUpdaterProps {
  status: UpdaterStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  error: string | null;
  onCheckNow: () => void;
  onOpenModal: () => void;
}

interface WorkspaceSidebarProps {
  appName: string;
  projects: ProjectEntry[];
  activeProjectId: string | null;
  isBusy: boolean;
  updater?: WorkspaceSidebarUpdaterProps;
  onSelectProject: (projectId: string) => void;
  onOpenCreateProject: () => void;
  onRemoveProject: (projectId: string) => void;
}

export function WorkspaceSidebar({
  appName,
  projects,
  activeProjectId,
  isBusy,
  updater,
  onSelectProject,
  onOpenCreateProject,
  onRemoveProject,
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
      {/* App header */}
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
            <div className="truncate text-xs font-medium text-zinc-100">
              {appName}
            </div>
          </div>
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

      {/* Projects list */}
      <div className="flex min-h-0 flex-1 flex-col py-2">
        {!collapsed && (
          <div className="px-3 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            Projetos
          </div>
        )}

        <nav
          aria-label="Projetos"
          className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto ${
            collapsed ? 'items-center px-1.5' : 'px-2'
          }`}
        >
          {projects.map((entry) => {
            const active = entry.id === activeProjectId;
            const tooltip = `${entry.name} · ${entry.projectRoot}`;

            if (collapsed) {
              return (
                <IconTooltip key={entry.id} label={tooltip} side="right">
                  <button
                    type="button"
                    onClick={() => onSelectProject(entry.id)}
                    aria-label={entry.name}
                    aria-current={active ? 'page' : undefined}
                    title={tooltip}
                    className={`relative flex h-8 w-8 items-center justify-center rounded-md text-[11px] font-medium transition focus:outline-none focus:ring-1 focus:ring-white/20 ${
                      active
                        ? 'border border-white/10 bg-white/[0.08] text-zinc-100'
                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <span>{entry.name.slice(0, 1).toUpperCase()}</span>
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full bg-emerald-400/90"
                      />
                    )}
                  </button>
                </IconTooltip>
              );
            }

            return (
              <div
                key={entry.id}
                className={`group flex items-center justify-between rounded-md border text-xs transition ${
                  active
                    ? 'border-white/10 bg-white/[0.06] text-zinc-100'
                    : 'border-transparent text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectProject(entry.id)}
                  aria-current={active ? 'page' : undefined}
                  title={entry.projectRoot}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus:outline-none focus:ring-1 focus:ring-white/20"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      active ? 'bg-emerald-400/90' : 'bg-zinc-700'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium leading-tight">
                      {entry.name}
                    </span>
                    <span
                      className="mt-0.5 block truncate font-mono text-[10px] text-zinc-500"
                      title={entry.projectRoot}
                    >
                      {entry.projectRoot}
                    </span>
                  </span>
                </button>

                <IconTooltip label="Remover projeto da lista" side="right">
                  <button
                    type="button"
                    onClick={() => onRemoveProject(entry.id)}
                    aria-label={`Remover projeto ${entry.name}`}
                    title={`Remover projeto ${entry.name} da lista`}
                    className="mr-1 flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-white/[0.06] hover:text-rose-300 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-1 focus:ring-white/20"
                  >
                    <CloseIcon className="h-3 w-3" />
                  </button>
                </IconTooltip>
              </div>
            );
          })}
        </nav>
      </div>

      {/* Create Project & Updater footer */}
      <div
        className={`shrink-0 border-t border-white/[0.06] ${
          collapsed ? 'flex flex-col items-center gap-1.5 p-2' : 'space-y-1.5 p-2'
        }`}
      >
        {collapsed ? (
          <IconTooltip label="Novo Projeto" side="right">
            <button
              type="button"
              onClick={onOpenCreateProject}
              disabled={isBusy}
              aria-label="Novo Projeto"
              title="Novo Projeto"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-zinc-200 transition hover:bg-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
            >
              <PlusIcon />
            </button>
          </IconTooltip>
        ) : (
          <button
            type="button"
            onClick={onOpenCreateProject}
            disabled={isBusy}
            aria-label="Novo Projeto"
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
          >
            <PlusIcon className="h-3 w-3" />
            <span>Novo Projeto</span>
          </button>
        )}

        {updater &&
          (collapsed ? (
            <IconTooltip
              label={
                updater.availableVersion
                  ? `Atualizar para v${updater.availableVersion}`
                  : updater.status === 'checking'
                    ? 'Verificando atualizações...'
                    : updater.status === 'upToDate'
                      ? 'Aplicativo atualizado'
                      : updater.currentVersion
                        ? `v${updater.currentVersion} · Verificar atualizações`
                        : 'Verificar atualizações'
              }
              side="right"
            >
              <button
                type="button"
                data-testid="sidebar-updater-btn"
                onClick={
                  updater.availableVersion
                    ? updater.onOpenModal
                    : updater.onCheckNow
                }
                disabled={updater.status === 'checking'}
                aria-label={
                  updater.availableVersion
                    ? `Atualizar para v${updater.availableVersion}`
                    : 'Verificar atualizações'
                }
                className={`relative flex h-7 w-7 items-center justify-center rounded-md transition focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-50 ${
                  updater.availableVersion
                    ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                {updater.availableVersion ? (
                  <DownloadIcon className="h-3.5 w-3.5" />
                ) : (
                  <RefreshIcon
                    className={`h-3 w-3 ${updater.status === 'checking' ? 'animate-spin' : ''}`}
                  />
                )}
                {updater.availableVersion && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400"
                  />
                )}
              </button>
            </IconTooltip>
          ) : updater.availableVersion ? (
            <button
              type="button"
              data-testid="sidebar-updater-btn"
              onClick={updater.onOpenModal}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 focus:outline-none focus:ring-1 focus:ring-emerald-400/50"
            >
              <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                Atualizar v{updater.availableVersion}
              </span>
            </button>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="truncate font-mono text-[10px] text-zinc-500">
                  {updater.currentVersion
                    ? `v${updater.currentVersion}`
                    : 'maestrinho'}
                </span>
                <button
                  type="button"
                  data-testid="sidebar-updater-btn"
                  onClick={updater.onCheckNow}
                  disabled={updater.status === 'checking'}
                  aria-label="Verificar atualizações"
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-200 disabled:cursor-wait disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-white/20"
                >
                  <RefreshIcon
                    className={`h-2.5 w-2.5 ${updater.status === 'checking' ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {updater.status === 'checking'
                      ? 'Verificando...'
                      : updater.status === 'upToDate'
                        ? 'Atualizado'
                        : 'Verificar'}
                  </span>
                </button>
              </div>
              {updater.status === 'error' && updater.error && (
                <p
                  role="alert"
                  className="truncate px-1 text-[10px] text-rose-300/90"
                  title={updater.error}
                >
                  {updater.error}
                </p>
              )}
            </div>
          ))}
      </div>
    </aside>
  );
}
