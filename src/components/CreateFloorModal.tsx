import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  buildWorktreeRelativePath,
  resolveFloorCwd,
  slugifyFloorName,
  validateCreateFloorInput,
} from '../lib/floorHelpers';

interface CreateFloorModalProps {
  projectRoot: string;
  isBusy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (params: {
    name: string;
    branch: string;
    baseRef?: string;
    copyEnv: boolean;
  }) => Promise<boolean>;
}

export function CreateFloorModal({
  projectRoot,
  isBusy,
  error,
  onCancel,
  onSubmit,
}: CreateFloorModalProps) {
  const titleId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [branchEdited, setBranchEdited] = useState(false);
  const [baseRef, setBaseRef] = useState('');
  const [copyEnv, setCopyEnv] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBusy, onCancel]);

  const previewRelative = buildWorktreeRelativePath(branch || name);
  const previewAbsolute = resolveFloorCwd(projectRoot, previewRelative);
  const displayedError = validationError ?? error;

  const handleNameChange = (value: string) => {
    setName(value);
    setValidationError(null);
    if (!branchEdited) {
      const slug = slugifyFloorName(value);
      setBranch(slug ? `feat/${slug}` : '');
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clientError = validateCreateFloorInput({ name, branch, baseRef });
    if (clientError) {
      setValidationError(clientError);
      return;
    }

    setValidationError(null);
    await onSubmit({
      name: name.trim(),
      branch: branch.trim(),
      baseRef: baseRef.trim() || undefined,
      copyEnv,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!isBusy) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-base font-semibold text-zinc-50">
              Novo Floor (Git Worktree)
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Cria uma branch e worktree isolada para rodar agentes em paralelo.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            aria-label="Fechar modal"
            className="rounded px-2 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="floor-name"
              className="block text-xs font-medium text-zinc-300"
            >
              Nome do Floor
            </label>
            <input
              ref={nameInputRef}
              id="floor-name"
              type="text"
              value={name}
              onChange={(event) => handleNameChange(event.target.value)}
              placeholder="Ex.: Feature Auth"
              className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          <div>
            <label
              htmlFor="floor-branch"
              className="block text-xs font-medium text-zinc-300"
            >
              Branch
            </label>
            <input
              id="floor-branch"
              type="text"
              value={branch}
              onChange={(event) => {
                setBranchEdited(true);
                setValidationError(null);
                setBranch(event.target.value);
              }}
              placeholder="Ex.: feat/auth"
              className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          <div>
            <label
              htmlFor="floor-base"
              className="block text-xs font-medium text-zinc-300"
            >
              Branch base (opcional)
            </label>
            <input
              id="floor-base"
              type="text"
              value={baseRef}
              onChange={(event) => {
                setValidationError(null);
                setBaseRef(event.target.value);
              }}
              placeholder="main (padrão: HEAD atual)"
              className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
            <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
              Caminho da worktree
            </div>
            <div
              data-testid="worktree-path-preview"
              className="mt-1 break-all font-mono text-xs text-zinc-300"
            >
              {previewAbsolute}
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={copyEnv}
              onChange={(event) => setCopyEnv(event.target.checked)}
              className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
            />
            <span>Copiar .env da pasta principal (se existir)</span>
          </label>

          {displayedError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {displayedError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isBusy}
              className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-500/50 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
            >
              {isBusy ? 'Criando…' : 'Criar Floor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
