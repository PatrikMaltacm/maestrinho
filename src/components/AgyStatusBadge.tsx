import type { ProviderInfo } from '../lib/providersClient';

interface AgyStatusBadgeProps {
  providers: readonly ProviderInfo[];
  loading: boolean;
  onRefresh?: () => void;
}

function resolveBadgeStyle(
  agy: ProviderInfo | undefined,
  loading: boolean,
): { label: string; className: string } {
  if (loading && !agy) {
    return {
      label: 'agy: verificando',
      className: 'border-zinc-700 bg-zinc-900 text-zinc-400',
    };
  }
  if (!agy) {
    return {
      label: 'agy: ?',
      className: 'border-zinc-700 bg-zinc-900 text-zinc-400',
    };
  }

  switch (agy.status.state) {
    case 'authenticated':
      return {
        label: 'agy: Logado',
        className: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
      };
    case 'unauthenticated':
      return {
        label: 'agy: Deslogado',
        className: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      };
    case 'notInstalled':
      return {
        label: 'agy: Não instalado',
        className: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
      };
    case 'timeout':
      return {
        label: 'agy: Timeout',
        className: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      };
    case 'error':
      return {
        label: 'agy: Erro',
        className: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
      };
    case 'notRequired':
      return {
        label: 'agy: Pronto',
        className: 'border-zinc-700 bg-zinc-900 text-zinc-300',
      };
  }
}

export function AgyStatusBadge({
  providers,
  loading,
  onRefresh,
}: AgyStatusBadgeProps) {
  const agy = providers.find((provider) => provider.id === 'agy');
  const style = resolveBadgeStyle(agy, loading);

  return (
    <span
      data-testid="agy-status-badge"
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${style.className}`}
      title={
        agy?.status.state === 'error'
          ? agy.status.message
          : (agy?.executablePath ?? undefined)
      }
    >
      <span>{style.label}</span>
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Atualizar status do agy"
          title="Atualizar status do agy"
          className="ml-0.5 text-[10px] opacity-75 transition hover:opacity-100 disabled:opacity-40"
        >
          ↻
        </button>
      )}
    </span>
  );
}
