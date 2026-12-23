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
    cols?: number | null;
    rows?: number | null;
  },
): PtySpawnRequest {
  return {
    id: extras?.id ?? null,
    nodeId: extras?.nodeId ?? null,
    floorId,
    command: spec.command,
    args: spec.args,
    cwd: spec.cwd,
    env: spec.env,
    cols: extras?.cols ?? null,
    rows: extras?.rows ?? null,
  };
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
