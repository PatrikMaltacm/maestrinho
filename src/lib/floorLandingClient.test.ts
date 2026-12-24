import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  buildDefaultPrTitle,
  classifyDiffLine,
  getFloorDiff,
  isSafeHttpUrl,
  mergeFloor,
  openFloorPr,
  resolveDefaultTargetBranch,
  type FloorDiffSummary,
  type FloorMergeResult,
  type FloorOpenPrResult,
} from './floorLandingClient';
import type { WorktreeInfo } from './floorsClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

describe('floorLandingClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('encaminha comandos IPC floor_diff, floor_merge e floor_open_pr', async () => {
    const diffSummary: FloorDiffSummary = {
      branch: 'feat/landing-ui',
      baseRef: 'main',
      aheadCount: 2,
      behindCount: 1,
      hasUncommittedChanges: false,
      uncommittedFiles: [],
      files: [{ path: 'src/a.ts', status: 'M', additions: 4, deletions: 1 }],
      patch: '@@ -1 +1 @@\n-old\n+new\n',
      truncated: false,
    };
    mockedInvoke.mockResolvedValueOnce(diffSummary);
    await expect(
      getFloorDiff({
        projectRoot: 'D:\\Projetos\\Área Café',
        floorWorkdir: '.worktrees/feat-landing-ui',
        baseRef: 'main',
      }),
    ).resolves.toEqual(diffSummary);
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_diff', {
      request: {
        projectRoot: 'D:\\Projetos\\Área Café',
        floorWorkdir: '.worktrees/feat-landing-ui',
        baseRef: 'main',
      },
    });

    const mergeResult: FloorMergeResult = {
      merged: true,
      targetBranch: 'main',
      sourceBranch: 'feat/landing-ui',
      strategy: 'squash',
      removedFloor: true,
      conflictingFiles: [],
      message: 'Merge concluído.',
    };
    mockedInvoke.mockResolvedValueOnce(mergeResult);
    await expect(
      mergeFloor({
        projectRoot: 'D:\\Projetos\\Área Café',
        floorId: 'floor-landing',
        floorWorkdir: '.worktrees/feat-landing-ui',
        sourceBranch: 'feat/landing-ui',
        targetBranch: 'main',
        strategy: 'squash',
        commitMessage: 'feat: landing',
        removeFloorAfter: true,
      }),
    ).resolves.toEqual(mergeResult);
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_merge', {
      request: {
        projectRoot: 'D:\\Projetos\\Área Café',
        floorId: 'floor-landing',
        floorWorkdir: '.worktrees/feat-landing-ui',
        sourceBranch: 'feat/landing-ui',
        targetBranch: 'main',
        strategy: 'squash',
        commitMessage: 'feat: landing',
        removeFloorAfter: true,
      },
    });

    const prResult: FloorOpenPrResult = {
      url: 'https://github.com/org/repo/pull/43',
      branch: 'feat/landing-ui',
      baseBranch: 'main',
      pushed: true,
    };
    mockedInvoke.mockResolvedValueOnce(prResult);
    await expect(
      openFloorPr({
        projectRoot: 'D:\\Projetos\\Área Café',
        floorWorkdir: '.worktrees/feat-landing-ui',
        branch: 'feat/landing-ui',
        baseBranch: 'main',
        title: 'feat: landing ui',
        body: 'Detalhes',
        draft: true,
        pushBranch: true,
      }),
    ).resolves.toEqual(prResult);
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_open_pr', {
      request: {
        projectRoot: 'D:\\Projetos\\Área Café',
        floorWorkdir: '.worktrees/feat-landing-ui',
        branch: 'feat/landing-ui',
        baseBranch: 'main',
        title: 'feat: landing ui',
        body: 'Detalhes',
        draft: true,
        pushBranch: true,
      },
    });
  });

  it('resolve branch destino padrão a partir da worktree principal', () => {
    const worktrees: WorktreeInfo[] = [
      {
        path: 'D:/repo',
        head: null,
        branch: 'develop',
        detached: false,
        bare: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        isMain: true,
      },
    ];
    expect(resolveDefaultTargetBranch(worktrees)).toBe('develop');
    expect(resolveDefaultTargetBranch([])).toBe('main');
  });

  it('formata título de PR padrão e classifica linhas de diff', () => {
    expect(buildDefaultPrTitle('feat/issue-43-floor-landing')).toBe(
      'feat: issue 43 floor landing',
    );
    expect(buildDefaultPrTitle('ajuste_rapido')).toBe('ajuste rapido');
    expect(buildDefaultPrTitle('')).toBe('');

    expect(classifyDiffLine('@@ -1,2 +1,3 @@')).toBe('hunk');
    expect(classifyDiffLine('+++ b/file.ts')).toBe('meta');
    expect(classifyDiffLine('--- a/file.ts')).toBe('meta');
    expect(classifyDiffLine('+const x = 1;')).toBe('add');
    expect(classifyDiffLine('-const x = 0;')).toBe('del');
    expect(classifyDiffLine(' const keep = true;')).toBe('context');
  });

  it('permite apenas URLs http/https para links de PR', () => {
    expect(isSafeHttpUrl('https://github.com/org/repo/pull/43')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:3000/pull/1')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('not-a-url')).toBe(false);
  });
});
