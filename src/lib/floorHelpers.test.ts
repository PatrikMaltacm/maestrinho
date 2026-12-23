import { describe, expect, it } from 'vitest';
import {
  buildFloorId,
  buildWorktreeRelativePath,
  formatErrorMessage,
  getFloorWorktreeStatus,
  resolveFloorCwd,
  slugifyFloorName,
  validateCreateFloorInput,
} from './floorHelpers';
import type { Floor } from '../types/workspace';

describe('floorHelpers', () => {
  it('gera slugs, ids unicos e caminhos de worktree seguros', () => {
    expect(slugifyFloorName('Feature Ação Auth!')).toBe('feature-acao-auth');
    expect(buildWorktreeRelativePath('feat/Área Café')).toBe(
      '.worktrees/feat-area-cafe',
    );
    expect(buildFloorId('Feature A', ['floor-feature-a'])).toBe(
      'floor-feature-a-2',
    );
  });

  it('resolve cwd corretamente para Windows e Unix', () => {
    expect(resolveFloorCwd('D:\\Projetos\\Café', '.')).toBe(
      'D:\\Projetos\\Café',
    );
    expect(
      resolveFloorCwd('D:\\Projetos\\Café', '.worktrees/feat-auth'),
    ).toBe('D:\\Projetos\\Café\\.worktrees\\feat-auth');
    expect(resolveFloorCwd('/home/dev/repo', '.worktrees/feat-auth')).toBe(
      '/home/dev/repo/.worktrees/feat-auth',
    );
  });

  it('valida campos de criacao de Floor e formata erros estruturados', () => {
    expect(
      validateCreateFloorInput({
        name: 'Auth',
        branch: 'feat/auth',
        baseRef: 'main',
      }),
    ).toBeNull();
    expect(
      validateCreateFloorInput({ name: ' ', branch: 'feat/auth', baseRef: '' }),
    ).toMatch(/nome/i);
    expect(
      validateCreateFloorInput({
        name: 'Auth',
        branch: '--evil',
        baseRef: '',
      }),
    ).toMatch(/Branch/i);
    expect(
      validateCreateFloorInput({
        name: 'Auth',
        branch: 'feat/auth',
        baseRef: 'main..dev',
      }),
    ).toMatch(/Branch base/i);

    expect(
      formatErrorMessage({ code: 'corrupted', message: 'JSON quebrado' }),
    ).toBe('JSON quebrado');
    expect(
      formatErrorMessage({ code: 'gitFailed', message: 'branch já existe' }),
    ).toBe('branch já existe');
    expect(formatErrorMessage(new Error('boom'))).toBe('boom');
  });

  it('determina status do worktree comparando caminhos normalizados', () => {
    const floor: Floor = {
      id: 'floor-auth',
      name: 'Auth',
      kind: 'worktree',
      workdir: '.worktrees/feat-auth',
      branch: 'feat/auth',
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    };

    expect(getFloorWorktreeStatus(floor, 'D:\\Repo', [])).toBe('unknown');
    expect(
      getFloorWorktreeStatus(floor, 'D:\\Repo', [
        {
          path: 'D:/repo/.worktrees/feat-auth',
          head: 'abc',
          branch: 'feat/auth',
          detached: false,
          bare: false,
          locked: true,
          lockReason: 'em uso',
          prunable: false,
          prunableReason: null,
          isMain: false,
        },
      ]),
    ).toBe('locked');
    expect(
      getFloorWorktreeStatus(floor, 'D:\\Repo', [
        {
          path: 'D:/repo',
          head: 'abc',
          branch: 'main',
          detached: false,
          bare: false,
          locked: false,
          lockReason: null,
          prunable: false,
          prunableReason: null,
          isMain: true,
        },
      ]),
    ).toBe('missing');
  });
});
