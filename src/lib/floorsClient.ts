import { invoke } from '@tauri-apps/api/core';

export type FloorErrorCode =
  | 'invalidProjectRoot'
  | 'invalidPath'
  | 'invalidRef'
  | 'invalidFloorId'
  | 'cannotRemoveMainWorktree'
  | 'cleanupFailed'
  | 'mergeConflict'
  | 'dirtyWorktree'
  | 'prCliUnavailable'
  | 'gitFailed'
  | 'timeout'
  | 'io';

export interface FloorError {
  code: FloorErrorCode;
  message: string;
}

export interface WorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  lockReason: string | null;
  prunable: boolean;
  prunableReason: string | null;
  isMain: boolean;
}

export interface FloorCreateRequest {
  projectRoot: string;
  branch: string;
  path: string;
  baseRef?: string | null;
  copyEnv?: boolean;
}

export interface FloorCreateResult {
  worktree: WorktreeInfo;
  copiedEnv: boolean;
}

export interface FloorRemoveRequest {
  projectRoot: string;
  floorId: string;
  worktreePath: string;
  force?: boolean;
}

export interface FloorPruneResult {
  details: string[];
}

const FLOOR_ERROR_CODES: ReadonlySet<string> = new Set<FloorErrorCode>([
  'invalidProjectRoot',
  'invalidPath',
  'invalidRef',
  'invalidFloorId',
  'cannotRemoveMainWorktree',
  'cleanupFailed',
  'mergeConflict',
  'dirtyWorktree',
  'prCliUnavailable',
  'gitFailed',
  'timeout',
  'io',
]);

export function isFloorError(value: unknown): value is FloorError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    FLOOR_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export async function listFloors(projectRoot: string): Promise<WorktreeInfo[]> {
  return invoke<WorktreeInfo[]>('floor_list', { projectRoot });
}

export async function createFloor(
  request: FloorCreateRequest,
): Promise<FloorCreateResult> {
  return invoke<FloorCreateResult>('floor_create', { request });
}

export async function removeFloor(
  request: FloorRemoveRequest,
): Promise<FloorPruneResult> {
  return invoke<FloorPruneResult>('floor_remove', { request });
}

export async function pruneFloors(
  projectRoot: string,
): Promise<FloorPruneResult> {
  return invoke<FloorPruneResult>('floor_prune', { projectRoot });
}
