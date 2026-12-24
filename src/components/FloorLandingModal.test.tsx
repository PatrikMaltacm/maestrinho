import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FloorLandingModal } from './FloorLandingModal';
import {
  getFloorDiff,
  mergeFloor,
  openFloorPr,
  type FloorDiffSummary,
} from '../lib/floorLandingClient';
import type { WorktreeInfo } from '../lib/floorsClient';
import { createDefaultCamera, type Floor } from '../types/workspace';

vi.mock('../lib/floorLandingClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/floorLandingClient')>(
    '../lib/floorLandingClient',
  );
  return {
    ...actual,
    getFloorDiff: vi.fn(),
    mergeFloor: vi.fn(),
    openFloorPr: vi.fn(),
  };
});

const mockedGetFloorDiff = vi.mocked(getFloorDiff);
const mockedMergeFloor = vi.mocked(mergeFloor);
const mockedOpenFloorPr = vi.mocked(openFloorPr);

const sampleFloor: Floor = {
  id: 'floor-feat-43',
  name: 'Feature 43',
  kind: 'worktree',
  workdir: '.worktrees/feat-43',
  branch: 'feat/issue-43-landing',
  camera: createDefaultCamera(),
  nodes: [],
  edges: [],
};

const sampleWorktrees: WorktreeInfo[] = [
  {
    path: 'D:/repo',
    head: '1111',
    branch: 'main',
    detached: false,
    bare: false,
    locked: false,
    lockReason: null,
    prunable: false,
    prunableReason: null,
    isMain: true,
  },
];

const sampleDiff: FloorDiffSummary = {
  branch: 'feat/issue-43-landing',
  baseRef: 'main',
  aheadCount: 3,
  behindCount: 1,
  hasUncommittedChanges: true,
  uncommittedFiles: ['src/wip.ts'],
  files: [
    { path: 'src/novo.ts', status: 'A', additions: 10, deletions: 0 },
    { path: 'README.md', status: 'M', additions: 2, deletions: 1 },
  ],
  patch: [
    'diff --git a/README.md b/README.md',
    '@@ -1 +1,2 @@',
    '-antigo',
    '+novo',
    ' contexto',
  ].join('\n'),
  truncated: true,
};

describe('FloorLandingModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetFloorDiff.mockResolvedValue(sampleDiff);
  });

  afterEach(() => {
    cleanup();
  });

  it('renderiza diff visual com status, ahead/behind, aviso de dirty e truncamento', async () => {
    render(
      <FloorLandingModal
        projectRoot="D:/repo"
        floor={sampleFloor}
        worktrees={sampleWorktrees}
        onClose={vi.fn()}
        onFloorMerged={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('src/novo.ts')).toBeTruthy();
    });
    expect(screen.getByTestId('diff-ahead-behind').textContent).toContain('↑3 ↓1');
    expect(screen.getByText('src/wip.ts')).toBeTruthy();
    expect(screen.getByText(/truncado em 512 KiB/i)).toBeTruthy();
    expect(screen.getByText('+novo').getAttribute('data-diff-kind')).toBe('add');
    expect(screen.getByText('-antigo').getAttribute('data-diff-kind')).toBe('del');
    expect(screen.getByText('@@ -1 +1,2 @@').getAttribute('data-diff-kind')).toBe('hunk');
  });

  it('exibe conflitos retornados pelo merge e chama onFloorMerged quando bem-sucedido', async () => {
    const onFloorMerged = vi.fn();
    mockedMergeFloor.mockResolvedValueOnce({
      merged: false,
      targetBranch: 'main',
      sourceBranch: 'feat/issue-43-landing',
      strategy: 'merge',
      removedFloor: false,
      conflictingFiles: ['README.md', 'src/index.ts'],
      message: 'Conflito detectado.',
    });

    render(
      <FloorLandingModal
        projectRoot="D:/repo"
        floor={sampleFloor}
        worktrees={sampleWorktrees}
        onClose={vi.fn()}
        onFloorMerged={onFloorMerged}
      />,
    );

    await waitFor(() => expect(mockedGetFloorDiff).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: /Merge Assistido/i }));
    fireEvent.click(screen.getByRole('button', { name: /Executar Merge/i }));

    await waitFor(() => {
      expect(screen.getByText('Conflito detectado.')).toBeTruthy();
    });
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.getByText('src/index.ts')).toBeTruthy();
    expect(onFloorMerged).not.toHaveBeenCalled();

    mockedMergeFloor.mockResolvedValueOnce({
      merged: true,
      targetBranch: 'main',
      sourceBranch: 'feat/issue-43-landing',
      strategy: 'squash',
      removedFloor: true,
      conflictingFiles: [],
      message: 'Merge squash concluído.',
    });

    fireEvent.click(screen.getByLabelText(/Squash/i));
    fireEvent.click(screen.getByLabelText(/Remover Floor após/i));
    fireEvent.change(screen.getByLabelText(/Mensagem de commit/i), {
      target: { value: 'feat: issue 43' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Executar Merge/i }));

    await waitFor(() => {
      expect(onFloorMerged).toHaveBeenCalledWith(
        expect.objectContaining({ merged: true, removedFloor: true }),
      );
    });
    expect(mockedMergeFloor).toHaveBeenLastCalledWith({
      projectRoot: 'D:/repo',
      floorId: 'floor-feat-43',
      floorWorkdir: '.worktrees/feat-43',
      sourceBranch: 'feat/issue-43-landing',
      targetBranch: 'main',
      strategy: 'squash',
      commitMessage: 'feat: issue 43',
      removeFloorAfter: true,
    });
  });

  it('abre PR em 1 clique com título pré-preenchido e exibe link seguro', async () => {
    mockedOpenFloorPr.mockResolvedValueOnce({
      url: 'https://github.com/org/repo/pull/43',
      branch: 'feat/issue-43-landing',
      baseBranch: 'main',
      pushed: true,
    });

    render(
      <FloorLandingModal
        projectRoot="D:/repo"
        floor={sampleFloor}
        worktrees={sampleWorktrees}
        onClose={vi.fn()}
        onFloorMerged={vi.fn()}
      />,
    );

    await waitFor(() => expect(mockedGetFloorDiff).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: /Abrir PR/i }));

    const titleInput = screen.getByLabelText(/Título do Pull Request/i) as HTMLInputElement;
    expect(titleInput.value).toBe('feat: issue 43 landing');

    fireEvent.change(screen.getByLabelText(/Descrição/i), {
      target: { value: 'Closes #43' },
    });
    fireEvent.click(screen.getByLabelText(/Draft/i));
    fireEvent.click(screen.getByRole('button', { name: /Abrir Pull Request/i }));

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'https://github.com/org/repo/pull/43' })).toBeTruthy();
    });
    const link = screen.getByRole('link', {
      name: 'https://github.com/org/repo/pull/43',
    });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
    expect(mockedOpenFloorPr).toHaveBeenCalledWith({
      projectRoot: 'D:/repo',
      floorWorkdir: '.worktrees/feat-43',
      branch: 'feat/issue-43-landing',
      baseBranch: 'main',
      title: 'feat: issue 43 landing',
      body: 'Closes #43',
      draft: true,
      pushBranch: true,
    });
  });

  it('descarta resposta tardia de diff ao trocar de Floor', async () => {
    let resolveFirst!: (value: FloorDiffSummary) => void;
    mockedGetFloorDiff.mockImplementationOnce(
      () =>
        new Promise<FloorDiffSummary>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { rerender } = render(
      <FloorLandingModal
        projectRoot="D:/repo"
        floor={sampleFloor}
        worktrees={sampleWorktrees}
        onClose={vi.fn()}
        onFloorMerged={vi.fn()}
      />,
    );

    const secondFloor: Floor = {
      ...sampleFloor,
      id: 'floor-feat-44',
      name: 'Feature 44',
      branch: 'feat/issue-44',
      workdir: '.worktrees/feat-44',
    };
    mockedGetFloorDiff.mockResolvedValueOnce({
      ...sampleDiff,
      branch: 'feat/issue-44',
      files: [{ path: 'src/floor-44.ts', status: 'A', additions: 1, deletions: 0 }],
    });

    rerender(
      <FloorLandingModal
        projectRoot="D:/repo"
        floor={secondFloor}
        worktrees={sampleWorktrees}
        onClose={vi.fn()}
        onFloorMerged={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('src/floor-44.ts')).toBeTruthy();
    });

    // Resolve stale response from first floor — UI must NOT revert.
    resolveFirst({
      ...sampleDiff,
      files: [{ path: 'src/stale-43.ts', status: 'A', additions: 1, deletions: 0 }],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('src/floor-44.ts')).toBeTruthy();
    expect(screen.queryByText('src/stale-43.ts')).toBeNull();
  });
});
