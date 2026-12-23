import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  MAX_NODE_TITLE_LENGTH,
  validateNodeTitle,
} from '../lib/canvasNodeHelpers';
import {
  buildProviderEntries,
  getProviderStatusSummary,
  type ProviderDescriptor,
  type ProviderEntry,
  type ProviderInfo,
} from '../lib/providersClient';
import type { AgentRole } from '../lib/rolesClient';
import { CloseIcon, ProviderIcon } from './Icons';

interface CreateTerminalModalProps {
  initialProviderId: string;
  floorRoot: string;
  providers: readonly ProviderInfo[];
  providersLoading: boolean;
  existingNodeCount: number;
  roles?: readonly AgentRole[];
  onCancel: () => void;
  onSubmit: (
    descriptor: ProviderDescriptor,
    title: string,
    roleId?: string | null,
  ) => void;
}

function getDefaultTitle(
  entry: ProviderEntry,
  existingNodeCount: number,
): string {
  return `${entry.shortLabel} ${existingNodeCount + 1}`;
}

export function CreateTerminalModal({
  initialProviderId,
  floorRoot,
  providers,
  providersLoading,
  existingNodeCount,
  roles = [],
  onCancel,
  onSubmit,
}: CreateTerminalModalProps) {
  const titleId = useId();
  const inputId = useId();
  const roleSelectId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);

  const entries = useMemo<ProviderEntry[]>(
    () => buildProviderEntries(providers),
    [providers],
  );

  const resolveEntry = (providerId: string): ProviderEntry =>
    entries.find((entry) => entry.id === providerId) ?? entries[0]!;

  const initialEntry = resolveEntry(initialProviderId);
  const [selectedProviderId, setSelectedProviderId] = useState(initialEntry.id);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [name, setName] = useState(() =>
    getDefaultTitle(initialEntry, existingNodeCount),
  );
  const [nameEdited, setNameEdited] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedEntry = resolveEntry(selectedProviderId);
  const selectedStatus = getProviderStatusSummary(
    selectedEntry.info,
    providersLoading,
  );

  useEffect(() => {
    const input = nameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onCancel]);

  const handleSelectProvider = (entry: ProviderEntry) => {
    setSelectedProviderId(entry.id);
    setValidationError(null);
    if (!nameEdited) {
      setName(getDefaultTitle(entry, existingNodeCount));
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateNodeTitle(name);
    if (!validation.ok) {
      setValidationError(validation.error);
      nameInputRef.current?.focus();
      return;
    }

    setValidationError(null);
    onSubmit(
      selectedEntry,
      validation.title,
      selectedRoleId ? selectedRoleId : null,
    );
  };

  const trimmedLength = name.trim().length;
  const commandPreview =
    selectedEntry.info?.executablePath ??
    (selectedEntry.kind === 'shell'
      ? selectedEntry.label
      : `${selectedEntry.label} (${selectedEntry.shortLabel})`);

  return (
    <div
      data-testid="create-terminal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="create-terminal-modal"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-white/10 bg-zinc-900 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={titleId} className="text-sm font-semibold text-zinc-50">
              Novo Terminal
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Escolha o provider e dê um nome para identificar o agente no canvas.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar modal"
            title="Fechar (Esc)"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <fieldset>
            <legend className="text-[11px] font-medium text-zinc-400">
              Quick Start
            </legend>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {entries.map((entry) => {
                const isSelected = entry.id === selectedEntry.id;
                const status = getProviderStatusSummary(
                  entry.info,
                  providersLoading,
                );
                const statusTitle = `${entry.label} — ${status.label}`;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`terminal-modal-provider-${entry.id}`}
                    aria-pressed={isSelected}
                    title={statusTitle}
                    onClick={() => handleSelectProvider(entry)}
                    className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs transition focus:outline-none focus:ring-1 focus:ring-white/25 ${
                      isSelected
                        ? 'border-white/25 bg-white/[0.09] text-zinc-50'
                        : 'border-white/[0.07] bg-zinc-950/60 text-zinc-400 hover:border-white/15 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ProviderIcon
                        kind={entry.kind}
                        className="h-3.5 w-3.5 shrink-0"
                      />
                      <span className="truncate font-medium">
                        {entry.shortLabel}
                      </span>
                    </span>
                    <span
                      aria-label={status.label}
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dotClass}`}
                    />
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={inputId}
                className="text-[11px] font-medium text-zinc-400"
              >
                Nome do terminal/agente
              </label>
              {trimmedLength > 60 && (
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    trimmedLength > MAX_NODE_TITLE_LENGTH
                      ? 'text-rose-300'
                      : 'text-zinc-500'
                  }`}
                >
                  {trimmedLength}/{MAX_NODE_TITLE_LENGTH}
                </span>
              )}
            </div>
            <input
              ref={nameInputRef}
              id={inputId}
              data-testid="terminal-modal-name-input"
              type="text"
              value={name}
              aria-invalid={validationError ? 'true' : undefined}
              onChange={(event) => {
                setNameEdited(true);
                setName(event.target.value);
                setValidationError(null);
              }}
              placeholder="Ex.: Dev, QA, Scrum Master"
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/20"
            />
            {validationError && (
              <p
                role="alert"
                data-testid="terminal-modal-error"
                className="mt-1.5 text-[11px] text-rose-300"
              >
                {validationError}
              </p>
            )}
          </div>

          {roles.length > 0 && (
            <div>
              <label
                htmlFor={roleSelectId}
                className="text-[11px] font-medium text-zinc-400"
              >
                Role (opcional)
              </label>
              <select
                id={roleSelectId}
                data-testid="terminal-modal-role-select"
                value={selectedRoleId}
                onChange={(event) => setSelectedRoleId(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/20"
              >
                <option value="">Nenhuma</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name} ({role.id})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-zinc-950/60 px-3 py-2.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                <ProviderIcon
                  kind={selectedEntry.kind}
                  className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                />
                <span
                  data-testid="terminal-modal-command"
                  title={commandPreview}
                  className="truncate font-mono text-zinc-300"
                >
                  {commandPreview}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-[10px] text-zinc-500">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${selectedStatus.dotClass}`}
                />
                <span>{selectedStatus.label}</span>
              </span>
            </div>
            <div
              data-testid="terminal-modal-cwd"
              title={floorRoot}
              className="truncate font-mono text-[10px] text-zinc-500"
            >
              {floorRoot}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white focus:outline-none focus:ring-1 focus:ring-white/40"
            >
              Criar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
