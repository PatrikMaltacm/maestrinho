import { invoke } from '@tauri-apps/api/core';

export type SessionErrorCode = 'invalidPath' | 'invalidNodeId' | 'io';

export interface SessionError {
  code: SessionErrorCode;
  message: string;
}

const SESSION_ERROR_CODES: ReadonlySet<string> = new Set<SessionErrorCode>([
  'invalidPath',
  'invalidNodeId',
  'io',
]);

export function isSessionError(value: unknown): value is SessionError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    SESSION_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export async function readSessionScrollback(
  projectRoot: string,
  nodeId: string,
): Promise<string | null> {
  return invoke<string | null>('session_read_scrollback', {
    projectRoot,
    nodeId,
  });
}

export async function clearSessionScrollback(
  projectRoot: string,
  nodeId: string,
): Promise<void> {
  return invoke<void>('session_clear_scrollback', {
    projectRoot,
    nodeId,
  });
}

export async function cleanupOrphanSessions(
  projectRoot: string,
  activeNodeIds: string[],
): Promise<number> {
  return invoke<number>('session_cleanup_orphans', {
    projectRoot,
    activeNodeIds,
  });
}

export async function listAgyConversations(): Promise<string[]> {
  return invoke<string[]>('provider_list_agy_conversations');
}
