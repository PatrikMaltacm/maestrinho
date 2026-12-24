import { invoke } from '@tauri-apps/api/core';
import type { ProviderKind } from '../types/workspace';
import type { PtySpawnRequest } from './ptyClient';

export type ProviderErrorCode =
  | 'notFound'
  | 'notInstalled'
  | 'invalidOption'
  | 'invalidCwd';

export interface ProviderError {
  code: ProviderErrorCode;
  message: string;
}

export type ProviderAuthStatus =
  | { state: 'authenticated' }
  | { state: 'unauthenticated' }
  | { state: 'notRequired' }
  | { state: 'notInstalled' }
  | { state: 'timeout' }
  | { state: 'error'; message: string };

export interface ProviderInfo {
  id: string;
  kind: ProviderKind;
  label: string;
  installed: boolean;
  executablePath: string | null;
  supportsLogin: boolean;
  supportsModelFlag: boolean;
  status: ProviderAuthStatus;
}

export interface LaunchOptions {
  model?: string | null;
  resumeSessionId?: string | null;
  extraArgs?: string[];
  env?: Record<string, string>;
}

export interface ProviderLaunchSpec {
  providerId: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

const PROVIDER_ERROR_CODES: ReadonlySet<string> = new Set<ProviderErrorCode>([
  'notFound',
  'notInstalled',
  'invalidOption',
  'invalidCwd',
]);

export function isProviderError(value: unknown): value is ProviderError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    PROVIDER_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export function toPtySpawnRequest(
  spec: ProviderLaunchSpec,
  floorId: string,
  extras?: {
    id?: string | null;
    nodeId?: string | null;
    roleId?: string | null;
    projectRoot?: string | null;
    cols?: number | null;
    rows?: number | null;
  },
): PtySpawnRequest {
  return {
    id: extras?.id ?? null,
    nodeId: extras?.nodeId ?? null,
    ...(extras?.roleId !== undefined ? { roleId: extras.roleId } : {}),
    ...(extras?.projectRoot !== undefined
      ? { projectRoot: extras.projectRoot }
      : {}),
    floorId,
    command: spec.command,
    args: spec.args,
    cwd: spec.cwd,
    env: spec.env,
    cols: extras?.cols ?? null,
    rows: extras?.rows ?? null,
  };
}

export interface ProviderDescriptor {
  id: string;
  kind: ProviderKind;
  label: string;
  shortLabel: string;
  nodeKind: 'agent' | 'terminal';
}

export interface ProviderEntry extends ProviderDescriptor {
  info?: ProviderInfo;
}

export function buildProviderEntries(
  providers: readonly ProviderInfo[],
): ProviderEntry[] {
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
}

export function getProviderStatusSummary(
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

export const BUILTIN_PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: 'agy',
    kind: 'agy',
    label: 'Antigravity CLI',
    shortLabel: 'agy',
    nodeKind: 'agent',
  },
  {
    id: 'claude',
    kind: 'claudeCode',
    label: 'Claude Code',
    shortLabel: 'Claude',
    nodeKind: 'agent',
  },
  {
    id: 'codex',
    kind: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    nodeKind: 'agent',
  },
  {
    id: 'gemini',
    kind: 'geminiCli',
    label: 'Gemini CLI',
    shortLabel: 'Gemini',
    nodeKind: 'agent',
  },
  {
    id: 'opencode',
    kind: 'openCode',
    label: 'OpenCode',
    shortLabel: 'OpenCode',
    nodeKind: 'agent',
  },
  {
    id: 'shell',
    kind: 'shell',
    label: 'Shell nativo',
    shortLabel: 'Shell',
    nodeKind: 'terminal',
  },
];

const SHELL_DESCRIPTOR = BUILTIN_PROVIDERS[BUILTIN_PROVIDERS.length - 1]!;

export function getProviderIdForKind(kind: ProviderKind | undefined): string {
  switch (kind) {
    case 'agy':
      return 'agy';
    case 'claudeCode':
      return 'claude';
    case 'codex':
      return 'codex';
    case 'geminiCli':
      return 'gemini';
    case 'openCode':
      return 'opencode';
    case 'shell':
    case 'custom':
    default:
      return 'shell';
  }
}

export function getProviderDescriptor(
  kind: ProviderKind | undefined,
): ProviderDescriptor {
  return (
    BUILTIN_PROVIDERS.find((provider) => provider.kind === kind) ??
    SHELL_DESCRIPTOR
  );
}

export async function listProviders(): Promise<ProviderInfo[]> {
  return invoke<ProviderInfo[]>('providers_list');
}

export async function checkProviderStatus(
  providerId: string,
): Promise<ProviderAuthStatus> {
  return invoke<ProviderAuthStatus>('provider_check_status', { providerId });
}

export async function resolveProviderLaunch(
  providerId: string,
  floorCwd: string,
  options?: LaunchOptions,
): Promise<ProviderLaunchSpec> {
  return invoke<ProviderLaunchSpec>('provider_resolve_launch', {
    providerId,
    floorCwd,
    options: options ?? null,
  });
}

export async function resolveProviderLogin(
  providerId: string,
  floorCwd: string,
): Promise<ProviderLaunchSpec> {
  return invoke<ProviderLaunchSpec>('provider_resolve_login', {
    providerId,
    floorCwd,
  });
}
