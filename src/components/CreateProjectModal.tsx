import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  extractFolderBasename,
  validateProjectName,
} from '../lib/projectsClient';
import { pickProjectRoot } from '../lib/workspaceClient';

interface CreateProjectModalProps {
  isBusy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (params: { name: string; projectRoot: string }) => Promise<boolean>;
}

export function CreateProjectModal({
  isBusy,
  error,
  onCancel,
  onSubmit,
}: CreateProjectModalProps) {
  const titleId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [projectRoot, setProjectRoot] = useState('');
  const [name, setName] = useState('');
  const [lastSuggestedName, setLastSuggestedName] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy && !pickingFolder) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isBusy, pickingFolder, onCancel]);

  const displayedError = validationError ?? error;

  const handlePickFolder = async () => {
    setValidationError(null);
    setPickingFolder(true);
    try {
      const selected = await pickProjectRoot();
      if (!selected) {
        return;
      }
      setProjectRoot(selected);
      const suggested = extractFolderBasename(selected);
      if (suggested && (!name.trim() || name === lastSuggestedName)) {
        setName(suggested);
        setLastSuggestedName(suggested);
      }
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : 'Falha ao selecionar pasta.',
      );
    } finally {
      setPickingFolder(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedRoot = projectRoot.trim();
    if (!trimmedRoot) {
      setValidationError('Selecione o diretório do projeto.');
      return;
    }

    const nameError = validateProjectName(name);
    if (nameError) {
      setValidationError(nameError);
      return;
    }

    setValidationError(null);
    await onSubmit({
      name: name.trim(),
      projectRoot: trimmedRoot,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!isBusy && !pickingFolder) {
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
              Novo projeto
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Escolha a pasta local e defina o nome exibido na barra lateral.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy || pickingFolder}
            aria-label="Fechar modal"
            className="rounded px-2 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="project-root"
              className="block text-xs font-medium text-zinc-300"
            >
              Diretório do projeto
            </label>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                id="project-root"
                type="text"
                value={projectRoot}
                onChange={(event) => {
                  setProjectRoot(event.target.value);
                  setValidationError(null);
                }}
                placeholder="Ex.: D:\Projetos\MeuApp"
                className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
              <button
                type="button"
                onClick={() => void handlePickFolder()}
                disabled={isBusy || pickingFolder}
                className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-50"
              >
                {pickingFolder ? 'Abrindo…' : 'Selecionar pasta'}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="project-name"
              className="block text-xs font-medium text-zinc-300"
            >
              Nome do projeto
            </label>
            <input
              ref={nameInputRef}
              id="project-name"
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setValidationError(null);
              }}
              placeholder="Ex.: Meu App"
              className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            />
          </div>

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
              disabled={isBusy || pickingFolder}
              className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-500/50 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isBusy || pickingFolder}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
            >
              {isBusy ? 'Criando…' : 'Criar projeto'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
