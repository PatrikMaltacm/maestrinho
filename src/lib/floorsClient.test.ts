import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  createFloor,
  isFloorError,
  listFloors,
  pruneFloors,
  removeFloor,
  type FloorCreateResult,
  type WorktreeInfo,
} from './floorsClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

const sampleWorktree: WorktreeInfo = {
  path: 'D:\\Projetos\\Área Café\\.worktrees\\feat-acao',
  head: '1111111111111111111111111111111111111111',
  branch: 'feat/acao',
  detached: false,
  bare: false,
  locked: false,
  lockReason: null,
  prunable: false,
  prunableReason: null,
  isMain: false,
};

describe('floorsClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reconhece apenas erros estruturados FloorError', () => {
    expect(
      isFloorError({ code: 'cannotRemoveMainWorktree', message: 'main' }),
    ).toBe(true);
    expect(
      isFloorError({ code: 'mergeConflict', message: 'conflito' }),
    ).toBe(true);
    expect(
      isFloorError({ code: 'dirtyWorktree', message: 'alterações pendentes' }),
    ).toBe(true);
    expect(
      isFloorError({ code: 'prCliUnavailable', message: 'gh ausente' }),
    ).toBe(true);
    expect(isFloorError({ code: 'unknown', message: 'nope' })).toBe(false);
    expect(isFloorError(null)).toBe(false);
  });

  it('encaminha comandos IPC floor_list, floor_create, floor_remove e floor_prune', async () => {
    mockedInvoke.mockResolvedValueOnce([sampleWorktree]);
    await expect(listFloors('D:\\Projetos\\Área Café')).resolves.toEqual([
      sampleWorktree,
    ]);
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_list', {
      projectRoot: 'D:\\Projetos\\Área Café',
    });

    const createResult: FloorCreateResult = {
      worktree: sampleWorktree,
      copiedEnv: true,
    };
    mockedInvoke.mockResolvedValueOnce(createResult);
    await expect(
      createFloor({
        projectRoot: 'D:\\Projetos\\Área Café',
        branch: 'feat/acao',
        path: '.worktrees/feat-acao',
        baseRef: 'main',
        copyEnv: true,
      }),
    ).resolves.toEqual(createResult);
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_create', {
      request: {
        projectRoot: 'D:\\Projetos\\Área Café',
        branch: 'feat/acao',
        path: '.worktrees/feat-acao',
        baseRef: 'main',
        copyEnv: true,
      },
    });

    mockedInvoke.mockResolvedValueOnce({ details: [] });
    await expect(
      removeFloor({
        projectRoot: 'D:\\Projetos\\Área Café',
        floorId: 'floor-wt-1',
        worktreePath: '.worktrees/feat-acao',
        force: true,
      }),
    ).resolves.toEqual({ details: [] });
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_remove', {
      request: {
        projectRoot: 'D:\\Projetos\\Área Café',
        floorId: 'floor-wt-1',
        worktreePath: '.worktrees/feat-acao',
        force: true,
      },
    });

    mockedInvoke.mockResolvedValueOnce({ details: ['Removing stale'] });
    await expect(pruneFloors('D:\\Projetos\\Área Café')).resolves.toEqual({
      details: ['Removing stale'],
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('floor_prune', {
      projectRoot: 'D:\\Projetos\\Área Café',
    });
  });
});
