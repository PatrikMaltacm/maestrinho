import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  buildDefaultPrTitle,
  classifyDiffLine,
  getFloorDiff,
  isSafeHttpUrl,
  mergeFloor,
  openFloorPr,
  resolveDefaultTargetBranch,
  type DiffLineKind,
  type FloorDiffSummary,
  type FloorMergeResult,
  type FloorMergeStrategy,
  type FloorOpenPrResult,
} from '../lib/floorLandingClient';
import { formatErrorMessage, validateGitRefClient } from '../lib/floorHelpers';
import type { WorktreeInfo } from '../lib/floorsClient';
import type { Floor } from '../types/workspace';
import {
  BranchIcon,
  CloseIcon,
  DiffIcon,
  MergeIcon,
  PullRequestIcon,
  RefreshIcon,
} from './Icons';

type LandingTab = 'diff' | 'merge' | 'pr';

interface FloorLandingModalProps {
  projectRoot: string;
  floor: Floor;
  worktrees: readonly WorktreeInfo[];
  onClose: () => void;
  onFloorMerged: (result: FloorMergeResult) => Promise<void> | void;
}

const DIFF_LINE_CLASS: Record<DiffLineKind, string> = {
  add: 'bg-emerald-500/12 text-emerald-200',
  del: 'bg-rose-500/12 text-rose-200',
  hunk: 'bg-sky-500/12 text-sky-300',
  meta: 'text-zinc-500',
  context: 'text-zinc-300',
};

const FILE_STATUS_BADGE: Record<string, string> = {
  A: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  M: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  D: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  R: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  C: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
};

const STRATEGY_OPTIONS: Array<{
  value: FloorMergeStrategy;
  label: string;
  hint: string;
}> = [
  {
    value: 'merge',
    label: 'Merge (--no-ff)',
    hint: 'Cria um commit de merge preservando o histórico do Floor.',
  },
  {
    value: 'squash',
    label: 'Squash',
    hint: 'Condensa todos os commits do Floor em um único commit no destino.',
  },
  {
    value: 'rebase',
    label: 'Rebase + Fast-forward',
    hint: 'Reaplica os commits sobre a branch destino e avança em linha reta.',
  },
];

export function FloorLandingModal(props: FloorLandingModalProps) {
  return (
    <FloorLandingModalContent
      key={`${props.projectRoot}:${props.floor.id}`}
      {...props}
    />
  );
}

function FloorLandingModalContent({
  projectRoot,
  floor,
  worktrees,
  onClose,
  onFloorMerged,
}: FloorLandingModalProps) {
  const titleId = useId();
  const defaultTarget = useMemo(
    () => resolveDefaultTargetBranch(worktrees),
    [worktrees],
  );
  const initialBranch = floor.branch ?? '';

  const [tab, setTab] = useState<LandingTab>('diff');
  const [baseRefOverride, setBaseRefOverride] = useState('');
  const [diffSummary, setDiffSummary] = useState<FloorDiffSummary | null>(null);
  const [diffLoading, setDiffLoading] = useState(true);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [targetBranch, setTargetBranch] = useState(defaultTarget);
  const [strategy, setStrategy] = useState<FloorMergeStrategy>('merge');
  const [commitMessage, setCommitMessage] = useState('');
  const [removeFloorAfter, setRemoveFloorAfter] = useState(false);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergeResult, setMergeResult] = useState<FloorMergeResult | null>(null);

  const [prTitle, setPrTitle] = useState(() =>
    buildDefaultPrTitle(initialBranch),
  );
  const [prBody, setPrBody] = useState('');
  const [prBaseBranch, setPrBaseBranch] = useState(defaultTarget);
  const [prDraft, setPrDraft] = useState(false);
  const [prPushBranch, setPrPushBranch] = useState(true);
  const [prBusy, setPrBusy] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<FloorOpenPrResult | null>(null);

  const mountedRef = useRef(true);
  const diffSeqRef = useRef(0);
  const mergeSeqRef = useRef(0);
  const prSeqRef = useRef(0);
  const titleEditedRef = useRef(false);

  const anyBusy = mergeBusy || prBusy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      diffSeqRef.current += 1;
      mergeSeqRef.current += 1;
      prSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !anyBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [anyBusy, onClose]);

  const applyDiffSuccess = useCallback(
    (summary: FloorDiffSummary, requestedBase?: string) => {
      setDiffSummary(summary);
      setDiffError(null);
      setDiffLoading(false);
      if (!titleEditedRef.current && summary.branch) {
        setPrTitle(buildDefaultPrTitle(summary.branch));
      }
      if (!requestedBase && summary.baseRef) {
        setTargetBranch((prev) => prev || summary.baseRef);
        setPrBaseBranch((prev) => prev || summary.baseRef);
      }
    },
    [],
  );

  const loadDiff = useCallback(
    async (requestedBase?: string) => {
      const seq = ++diffSeqRef.current;
      setDiffLoading(true);
      setDiffError(null);
      try {
        const summary = await getFloorDiff({
          projectRoot,
          floorWorkdir: floor.workdir,
          baseRef: requestedBase?.trim() ? requestedBase.trim() : null,
        });
        if (!mountedRef.current || seq !== diffSeqRef.current) {
          return;
        }
        applyDiffSuccess(summary, requestedBase);
      } catch (err) {
        if (!mountedRef.current || seq !== diffSeqRef.current) {
          return;
        }
        setDiffSummary(null);
        setDiffError(formatErrorMessage(err));
        setDiffLoading(false);
      }
    },
    [projectRoot, floor.workdir, applyDiffSuccess],
  );

  useEffect(() => {
    const seq = ++diffSeqRef.current;
    let cancelled = false;
    getFloorDiff({
      projectRoot,
      floorWorkdir: floor.workdir,
      baseRef: null,
    })
      .then((summary) => {
        if (cancelled || !mountedRef.current || seq !== diffSeqRef.current) {
          return;
        }
        applyDiffSuccess(summary);
      })
      .catch((err: unknown) => {
        if (cancelled || !mountedRef.current || seq !== diffSeqRef.current) {
          return;
        }
        setDiffSummary(null);
        setDiffError(formatErrorMessage(err));
        setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectRoot, floor.workdir, applyDiffSuccess]);

  const sourceBranch = diffSummary?.branch ?? floor.branch ?? '';

  const availableTargetBranches = useMemo(() => {
    const set = new Set<string>();
    set.add(defaultTarget);
    for (const wt of worktrees) {
      if (wt.branch && wt.branch !== sourceBranch) {
        set.add(wt.branch);
      }
    }
    return Array.from(set);
  }, [defaultTarget, worktrees, sourceBranch]);

  const handleMergeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMergeError(null);
    setMergeResult(null);

    if (!sourceBranch) {
      setMergeError(
        'Não foi possível identificar a branch de origem deste Floor.',
      );
      return;
    }
    const targetErr = validateGitRefClient(
      targetBranch.trim(),
      'Branch destino',
    );
    if (targetErr) {
      setMergeError(targetErr);
      return;
    }
    if (targetBranch.trim() === sourceBranch) {
      setMergeError('A branch de destino deve ser diferente da branch do Floor.');
      return;
    }

    const seq = ++mergeSeqRef.current;
    setMergeBusy(true);
    try {
      const result = await mergeFloor({
        projectRoot,
        floorId: floor.id,
        floorWorkdir: floor.workdir,
        sourceBranch,
        targetBranch: targetBranch.trim(),
        strategy,
        commitMessage: commitMessage.trim() || null,
        removeFloorAfter,
      });
      if (!mountedRef.current || seq !== mergeSeqRef.current) {
        return;
      }
      setMergeResult(result);
      if (result.merged) {
        await onFloorMerged(result);
        if (mountedRef.current && seq === mergeSeqRef.current && !result.removedFloor) {
          void loadDiff(baseRefOverride);
        }
      }
    } catch (err) {
      if (!mountedRef.current || seq !== mergeSeqRef.current) {
        return;
      }
      setMergeError(formatErrorMessage(err));
    } finally {
      if (mountedRef.current && seq === mergeSeqRef.current) {
        setMergeBusy(false);
      }
    }
  };

  const handlePrSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPrError(null);
    setPrResult(null);

    if (!sourceBranch) {
      setPrError('Não foi possível identificar a branch deste Floor.');
      return;
    }
    const baseErr = validateGitRefClient(prBaseBranch.trim(), 'Branch base');
    if (baseErr) {
      setPrError(baseErr);
      return;
    }
    const trimmedTitle = prTitle.trim();
    if (!trimmedTitle) {
      setPrError('Informe um título para o Pull Request.');
      return;
    }
    if (/[\r\n]/.test(trimmedTitle)) {
      setPrError('O título do Pull Request deve estar em uma única linha.');
      return;
    }

    const seq = ++prSeqRef.current;
    setPrBusy(true);
    try {
      const result = await openFloorPr({
        projectRoot,
        floorWorkdir: floor.workdir,
        branch: sourceBranch,
        baseBranch: prBaseBranch.trim(),
        title: trimmedTitle,
        body: prBody,
        draft: prDraft,
        pushBranch: prPushBranch,
      });
      if (!mountedRef.current || seq !== prSeqRef.current) {
        return;
      }
      setPrResult(result);
    } catch (err) {
      if (!mountedRef.current || seq !== prSeqRef.current) {
        return;
      }
      setPrError(formatErrorMessage(err));
    } finally {
      if (mountedRef.current && seq === prSeqRef.current) {
        setPrBusy(false);
      }
    }
  };

  const patchText = diffSummary?.patch ?? '';
  const patchLines = useMemo(
    () => (patchText ? patchText.split(/\r?\n/) : []),
    [patchText],
  );

  const safePrUrl = prResult && isSafeHttpUrl(prResult.url) ? prResult.url : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!anyBusy) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-zinc-800 px-6 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-zinc-50">
              Land Floor · {floor.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <span className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
                <BranchIcon className="h-3 w-3 text-emerald-400" />
                {sourceBranch || 'detached'}
              </span>
              {diffSummary && (
                <>
                  <span className="text-zinc-500">→</span>
                  <span className="font-mono text-[11px] text-zinc-300">
                    {diffSummary.baseRef}
                  </span>
                  <span
                    data-testid="diff-ahead-behind"
                    className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
                  >
                    ↑{diffSummary.aheadCount} ↓{diffSummary.behindCount}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={anyBusy}
            aria-label="Fechar modal"
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/60 disabled:opacity-40"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Ações de landing do Floor"
          className="flex shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950/40 px-6 py-2"
        >
          {(
            [
              { id: 'diff', label: 'Diff Visual', Icon: DiffIcon },
              { id: 'merge', label: 'Merge Assistido', Icon: MergeIcon },
              { id: 'pr', label: 'Abrir PR', Icon: PullRequestIcon },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                  active
                    ? 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-200'
                    : 'border border-transparent text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {tab === 'diff' && (
            <div role="tabpanel" aria-label="Diff Visual" className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="landing-base-ref"
                  className="text-xs text-zinc-400"
                >
                  Base:
                </label>
                <input
                  id="landing-base-ref"
                  type="text"
                  value={baseRefOverride}
                  onChange={(event) => setBaseRefOverride(event.target.value)}
                  placeholder={diffSummary?.baseRef ?? defaultTarget}
                  className="w-44 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                />
                <button
                  type="button"
                  onClick={() => void loadDiff(baseRefOverride)}
                  disabled={diffLoading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800/70 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-500/40 disabled:opacity-50"
                >
                  <RefreshIcon className="h-3 w-3" />
                  <span>{diffLoading ? 'Atualizando…' : 'Atualizar diff'}</span>
                </button>
              </div>

              {diffError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
                >
                  {diffError}
                </div>
              )}

              {diffSummary?.hasUncommittedChanges && (
                <div
                  role="status"
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
                >
                  <p className="font-medium">
                    Atenção: há {diffSummary.uncommittedFiles.length}{' '}
                    alteração(ões) não commitada(s) neste Floor.
                  </p>
                  <ul className="mt-1.5 list-inside list-disc space-y-0.5 font-mono text-[11px] text-amber-100/90">
                    {diffSummary.uncommittedFiles.map((file) => (
                      <li key={file} className="break-all">
                        {file}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {diffLoading && !diffSummary && (
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-6 text-center text-xs text-zinc-400">
                  Carregando diff do Floor…
                </div>
              )}

              {diffSummary && (
                <>
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950/60">
                    <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-xs">
                      <span className="font-medium text-zinc-200">
                        Arquivos alterados ({diffSummary.files.length})
                      </span>
                    </div>
                    {diffSummary.files.length === 0 ? (
                      <p className="px-3 py-3 text-xs text-zinc-400">
                        Nenhuma diferença commitada entre{' '}
                        <code className="text-zinc-200">
                          {diffSummary.baseRef}
                        </code>{' '}
                        e{' '}
                        <code className="text-zinc-200">
                          {diffSummary.branch}
                        </code>
                        .
                      </p>
                    ) : (
                      <ul className="divide-y divide-zinc-800/70">
                        {diffSummary.files.map((file) => {
                          const badge =
                            FILE_STATUS_BADGE[file.status] ??
                            'border-zinc-600 bg-zinc-800 text-zinc-200';
                          return (
                            <li
                              key={`${file.status}:${file.path}`}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-semibold ${badge}`}
                                >
                                  {file.status}
                                </span>
                                <span className="truncate font-mono text-zinc-200">
                                  {file.path}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                                <span className="text-emerald-400">
                                  +{file.additions}
                                </span>
                                <span className="text-rose-400">
                                  -{file.deletions}
                                </span>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  {diffSummary.truncated && (
                    <div
                      role="status"
                      className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200"
                    >
                      O patch foi truncado em 512 KiB para manter a interface
                      responsiva. Use o terminal ou um PR para inspecionar o
                      restante.
                    </div>
                  )}

                  {patchLines.length > 0 && (
                    <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                      <div className="overflow-x-auto py-2 font-mono text-[11px] leading-relaxed">
                        {patchLines.map((line, index) => {
                          const kind = classifyDiffLine(line);
                          return (
                            <div
                              key={index}
                              data-diff-kind={kind}
                              className={`whitespace-pre px-3 ${DIFF_LINE_CLASS[kind]}`}
                            >
                              {line || ' '}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === 'merge' && (
            <form
              role="tabpanel"
              aria-label="Merge Assistido"
              onSubmit={handleMergeSubmit}
              className="space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="merge-source"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Branch origem
                  </label>
                  <input
                    id="merge-source"
                    type="text"
                    value={sourceBranch}
                    readOnly
                    className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-xs text-zinc-300"
                  />
                </div>
                <div>
                  <label
                    htmlFor="merge-target"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Branch destino
                  </label>
                  <input
                    id="merge-target"
                    type="text"
                    list="landing-target-branches"
                    value={targetBranch}
                    onChange={(event) => setTargetBranch(event.target.value)}
                    placeholder="main"
                    className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                  <datalist id="landing-target-branches">
                    {availableTargetBranches.map((branch) => (
                      <option key={branch} value={branch} />
                    ))}
                  </datalist>
                </div>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-zinc-300">
                  Estratégia de merge
                </legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {STRATEGY_OPTIONS.map((option) => {
                    const selected = strategy === option.value;
                    return (
                      <label
                        key={option.value}
                        className={`flex cursor-pointer flex-col rounded-lg border p-3 text-xs transition ${
                          selected
                            ? 'border-emerald-500/60 bg-emerald-500/10 text-zinc-100'
                            : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                        }`}
                      >
                        <div className="flex items-center gap-2 font-medium">
                          <input
                            type="radio"
                            name="merge-strategy"
                            value={option.value}
                            checked={selected}
                            onChange={() => setStrategy(option.value)}
                            className="accent-emerald-500"
                          />
                          <span>{option.label}</span>
                        </div>
                        <span className="mt-1.5 text-[11px] leading-snug text-zinc-400">
                          {option.hint}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {strategy !== 'rebase' && (
                <div>
                  <label
                    htmlFor="merge-commit-message"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Mensagem de commit (opcional)
                  </label>
                  <input
                    id="merge-commit-message"
                    type="text"
                    value={commitMessage}
                    onChange={(event) => setCommitMessage(event.target.value)}
                    placeholder={
                      strategy === 'squash'
                        ? `Squash merge '${sourceBranch}' into '${targetBranch}'`
                        : `Merge branch '${sourceBranch}' into '${targetBranch}'`
                    }
                    className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                </div>
              )}

              <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={removeFloorAfter}
                  onChange={(event) =>
                    setRemoveFloorAfter(event.target.checked)
                  }
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                />
                <span>Remover Floor após o merge bem-sucedido</span>
              </label>

              {mergeError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
                >
                  {mergeError}
                </div>
              )}

              {mergeResult && !mergeResult.merged && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-3 text-xs text-rose-200"
                >
                  <p className="font-medium">{mergeResult.message}</p>
                  {mergeResult.conflictingFiles.length > 0 && (
                    <div className="mt-2">
                      <p className="text-[11px] font-medium text-rose-300">
                        Arquivos em conflito:
                      </p>
                      <ul className="mt-1 list-inside list-disc space-y-0.5 font-mono text-[11px] text-rose-100">
                        {mergeResult.conflictingFiles.map((file) => (
                          <li key={file} className="break-all">
                            {file}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {mergeResult && mergeResult.merged && (
                <div
                  role="status"
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-200"
                >
                  <p className="font-medium">{mergeResult.message}</p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={mergeBusy}
                  className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-500/50 disabled:opacity-50"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={mergeBusy || Boolean(mergeResult?.removedFloor)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
                >
                  <MergeIcon className="h-3.5 w-3.5" />
                  <span>{mergeBusy ? 'Fazendo merge…' : 'Executar Merge'}</span>
                </button>
              </div>
            </form>
          )}

          {tab === 'pr' && (
            <form
              role="tabpanel"
              aria-label="Abrir PR"
              onSubmit={handlePrSubmit}
              className="space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="pr-head"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Branch (head)
                  </label>
                  <input
                    id="pr-head"
                    type="text"
                    value={sourceBranch}
                    readOnly
                    className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-xs text-zinc-300"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pr-base"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Branch base
                  </label>
                  <input
                    id="pr-base"
                    type="text"
                    list="landing-target-branches"
                    value={prBaseBranch}
                    onChange={(event) => setPrBaseBranch(event.target.value)}
                    placeholder="main"
                    className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="pr-title"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Título do Pull Request
                </label>
                <input
                  id="pr-title"
                  type="text"
                  value={prTitle}
                  onChange={(event) => {
                    titleEditedRef.current = true;
                    setPrTitle(event.target.value);
                  }}
                  placeholder="feat: resumo da alteração"
                  className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>

              <div>
                <label
                  htmlFor="pr-body"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Descrição
                </label>
                <textarea
                  id="pr-body"
                  rows={5}
                  value={prBody}
                  onChange={(event) => setPrBody(event.target.value)}
                  placeholder="Descreva o contexto, alterações e como testar…"
                  className="mt-1.5 w-full resize-y rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>

              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={prPushBranch}
                    onChange={(event) => setPrPushBranch(event.target.checked)}
                    className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                  <span>Fazer push automático da branch antes de abrir o PR</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={prDraft}
                    onChange={(event) => setPrDraft(event.target.checked)}
                    className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                  <span>Abrir como Draft (rascunho)</span>
                </label>
              </div>

              {prError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
                >
                  {prError}
                </div>
              )}

              {prResult && (
                <div
                  role="status"
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-200"
                >
                  <p className="font-medium">Pull Request criado com sucesso!</p>
                  {safePrUrl ? (
                    <a
                      href={safePrUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1 inline-block break-all font-mono text-[11px] text-emerald-300 underline hover:text-emerald-100"
                    >
                      {safePrUrl}
                    </a>
                  ) : (
                    <span className="mt-1 block break-all font-mono text-[11px]">
                      {prResult.url}
                    </span>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={prBusy}
                  className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-500/50 disabled:opacity-50"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={prBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
                >
                  <PullRequestIcon className="h-3.5 w-3.5" />
                  <span>{prBusy ? 'Abrindo PR…' : 'Abrir Pull Request'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
