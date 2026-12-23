import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_PROVIDERS,
  type ProviderDescriptor,
  type ProviderInfo,
} from '../lib/providersClient';
import { IconTooltip } from './IconTooltip';
import { ChevronDownIcon, ProviderIcon, RefreshIcon } from './Icons';

interface ProviderMenuProps {
  providers: readonly ProviderInfo[];
  loading: boolean;
  onSelectProvider: (provider: ProviderDescriptor) => void;
  onRefreshProviders?: () => void;
}

interface MenuEntry extends ProviderDescriptor {
  info?: ProviderInfo;
}

function getStatusSummary(
  info: ProviderInfo | undefined,
  loading: boolean,
): { label: string; dotClass: string } {
  if (!info) {
    return loading
      ? { label: 'Verificando', dotClass: 'bg-zinc-500 animate-pulse' }
      : { label: '—', dotClass: 'bg-zinc-600' };
  }

  switch (info.status.state) {
    case 'authenticated':
      return { label: 'Logado', dotClass: 'bg-emerald-400' };
    case 'notRequired':
      return info.installed
        ? { label: 'Instalado', dotClass: 'bg-emerald-400/80' }
        : { label: 'Não instalado', dotClass: 'bg-zinc-600' };
    case 'unauthenticated':
      return { label: 'Deslogado', dotClass: 'bg-amber-400' };
    case 'notInstalled':
      return { label: 'Não instalado', dotClass: 'bg-zinc-600' };
    case 'timeout':
      return { label: 'Timeout', dotClass: 'bg-amber-400' };
    case 'error':
      return { label: 'Erro', dotClass: 'bg-rose-400' };
  }
}

export function ProviderMenu({
  providers,
  loading,
  onSelectProvider,
  onRefreshProviders,
}: ProviderMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const entries = useMemo<MenuEntry[]>(() => {
    if (providers.length === 0) {
      return BUILTIN_PROVIDERS.map((descriptor) => ({ ...descriptor }));
    }
    return providers.map((info) => {
      const builtin = BUILTIN_PROVIDERS.find(
        (candidate) => candidate.id === info.id || candidate.kind === info.kind,
      );
      return {
        id: info.id,
        kind: info.kind,
        label: info.label,
        shortLabel: builtin?.shortLabel ?? info.label,
        nodeKind: info.kind === 'shell' ? 'terminal' : 'agent',
        info,
      };
    });
  }, [providers]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex shrink-0 items-center">
      <IconTooltip label="Mais providers" side="bottom">
        <button
          type="button"
          data-testid="provider-menu-trigger"
          aria-label="Mais providers"
          title="Mais providers"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className={`flex h-7 w-5 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20 ${
            open ? 'bg-white/[0.08] text-zinc-100' : ''
          }`}
        >
          <ChevronDownIcon className="h-3 w-3" />
        </button>
      </IconTooltip>

      {open && (
        <div
          role="menu"
          aria-label="Providers registrados"
          data-testid="provider-menu-popover"
          className="absolute top-9 left-1/2 z-50 w-56 -translate-x-1/2 rounded-xl border border-white/10 bg-zinc-900/95 p-1 shadow-2xl backdrop-blur-sm"
        >
          <div className="px-2 py-1 text-[10px] font-medium tracking-wide text-zinc-500">
            Providers
          </div>

          <div className="space-y-0.5">
            {entries.map((entry) => {
              const status = getStatusSummary(entry.info, loading);
              const detail =
                entry.info?.status.state === 'error'
                  ? `${entry.label} — ${entry.info.status.message}`
                  : entry.info?.executablePath
                    ? `${entry.label} (${entry.info.executablePath})`
                    : entry.label;

              return (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  data-testid={`provider-menu-item-${entry.id}`}
                  title={detail}
                  onClick={() => {
                    onSelectProvider(entry);
                    setOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.08] hover:text-zinc-50 focus:bg-white/[0.08] focus:outline-none"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ProviderIcon
                      kind={entry.kind}
                      className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                    />
                    <span className="truncate">{entry.label}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-[10px] text-zinc-500">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`}
                    />
                    <span>{status.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {onRefreshProviders && (
            <>
              <div className="my-1 h-px bg-white/[0.07]" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                disabled={loading}
                onClick={onRefreshProviders}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100 disabled:opacity-40"
              >
                <RefreshIcon className="h-3 w-3 shrink-0" />
                <span>{loading ? 'Atualizando…' : 'Atualizar status'}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
