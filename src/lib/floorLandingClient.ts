import { invoke } from '@tauri-apps/api/core';
import type { WorktreeInfo } from './floorsClient';

export interface FloorDiffRequest {
  projectRoot: string;
  floorWorkdir: string;
  baseRef?: string | null;
}

export interface FloorDiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface FloorDiffSummary {
  branch: string;
  baseRef: string;
  aheadCount: number;
  behindCount: number;
  hasUncommittedChanges: boolean;
  uncommittedFiles: string[];
  files: FloorDiffFile[];
  patch: string;
  truncated: boolean;
}

export type FloorMergeStrategy = 'merge' | 'squash' | 'rebase';

export interface FloorMergeRequest {
  projectRoot: string;
  floorId: string;
  floorWorkdir: string;
  sourceBranch: string;
  targetBranch: string;
  strategy: FloorMergeStrategy;
  commitMessage?: string | null;
  removeFloorAfter: boolean;
}

export interface FloorMergeResult {
  merged: boolean;
  targetBranch: string;
  sourceBranch: string;
  strategy: FloorMergeStrategy;
  removedFloor: boolean;
  conflictingFiles: string[];
  message: string;
}

export interface FloorOpenPrRequest {
  projectRoot: string;
  floorWorkdir: string;
  branch: string;
  baseBranch: string;
  title: string;
  body: string;
  draft: boolean;
  pushBranch: boolean;
}

export interface FloorOpenPrResult {
  url: string;
  branch: string;
  baseBranch: string;
  pushed: boolean;
}

export async function getFloorDiff(
  request: FloorDiffRequest,
): Promise<FloorDiffSummary> {
  return invoke<FloorDiffSummary>('floor_diff', { request });
}

export async function mergeFloor(
  request: FloorMergeRequest,
): Promise<FloorMergeResult> {
  return invoke<FloorMergeResult>('floor_merge', { request });
}

export async function openFloorPr(
  request: FloorOpenPrRequest,
): Promise<FloorOpenPrResult> {
  return invoke<FloorOpenPrResult>('floor_open_pr', { request });
}

export function resolveDefaultTargetBranch(
  worktrees: readonly WorktreeInfo[],
  fallback = 'main',
): string {
  const mainWt = worktrees.find((wt) => wt.isMain);
  const branch = mainWt?.branch?.trim();
  return branch || fallback;
}

export function buildDefaultPrTitle(branch: string | null | undefined): string {
  const trimmed = branch?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    const prefix = trimmed.slice(0, slashIdx);
    const rest = trimmed
      .slice(slashIdx + 1)
      .replace(/[-_]+/g, ' ')
      .trim();
    return rest ? `${prefix}: ${rest}` : trimmed;
  }
  return trimmed.replace(/[-_]+/g, ' ').trim();
}

export type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'context';

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith('@@')) {
    return 'hunk';
  }
  if (
    line.startsWith('diff --git ') ||
    line.startsWith('index ') ||
    line.startsWith('new file mode ') ||
    line.startsWith('deleted file mode ') ||
    line.startsWith('similarity index ') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ')
  ) {
    return 'meta';
  }
  if (line.startsWith('+')) {
    return 'add';
  }
  if (line.startsWith('-')) {
    return 'del';
  }
  return 'context';
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
