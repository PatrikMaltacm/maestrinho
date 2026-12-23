import type { ProviderInfo } from '../lib/providersClient';
import { IconTooltip } from './IconTooltip';
import { AgyIcon } from './Icons';

interface AgyStatusBadgeProps {
  providers: readonly ProviderInfo[];
  loading: boolean;
  onRefresh?: () => void;
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right';
}

function resolveStatusIndicator(
  agy: ProviderInfo | undefined,
  loading: boolean,
): { label: string; dotClass: string } {
  if (loading && !agy) {
    return {
      label: 'agy: verificando',
      dotClass: 'bg-zinc-500 animate-pulse',
    };
  }
  if (!agy) {
    return {
      label: 'agy: status desconhecido',
      dotClass: 'bg-zinc-600',
    };
  }

  switch (agy.status.state) {
    case 'authenticated':
      return {
        label: 'agy: Logado',
        dotClass: 'bg-emerald-400',
      };
    case 'unauthenticated':
      return {
        label: 'agy: Deslogado',
        dotClass: 'bg-amber-400',
      };
    case 'notInstalled':
      return {
        label: 'agy: Não instalado',
        dotClass: 'bg-rose-400',
      };
    case 'timeout':
      return {
        label: 'agy: Timeout',
        dotClass: 'bg-amber-400',
      };
    case 'error':
      return {
        label: 'agy: Erro',
        dotClass: 'bg-rose-400',
      };
    case 'notRequired':
      return {
        label: 'agy: Pronto',
        dotClass: 'bg-zinc-400',
      };
  }
}

export function AgyStatusBadge({
  providers,
  loading,
  onRefresh,
  tooltipSide = 'bottom',
}: AgyStatusBadgeProps) {
  const agy = providers.find((provider) => provider.id === 'agy');
  const indicator = resolveStatusIndicator(agy, loading);
  const detail =
    agy?.status.state === 'error'
      ? `${indicator.label} — ${agy.status.message}`
      : agy?.executablePath
        ? `${indicator.label} (${agy.executablePath})`
        : indicator.label;
  const tooltipText = onRefresh
    ? `${indicator.label} · atualizar`
    : indicator.label;

  const content = (
    <span className="relative inline-flex items-center justify-center">
      <AgyIcon className="h-3.5 w-3.5 text-zinc-400" />
      <span
        aria-hidden="true"
        className={`absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-zinc-950 ${indicator.dotClass}`}
      />
    </span>
  );

  if (onRefresh) {
    return (
      <IconTooltip label={tooltipText} side={tooltipSide}>
        <button
          type="button"
          data-testid="agy-status-badge"
          onClick={onRefresh}
          disabled={loading}
          aria-label={`${indicator.label}. Atualizar status do agy`}
          title={detail}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-300 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-40"
        >
          {content}
        </button>
      </IconTooltip>
    );
  }

  return (
    <IconTooltip label={indicator.label} side={tooltipSide}>
      <span
        data-testid="agy-status-badge"
        aria-label={indicator.label}
        title={detail}
        className="inline-flex h-6 w-6 items-center justify-center rounded-md"
      >
        {content}
      </span>
    </IconTooltip>
  );
}
