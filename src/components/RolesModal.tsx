import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { formatErrorMessage } from '../lib/floorHelpers';
import {
  deleteRole,
  isRoleError,
  loadProjectInstructions,
  ROLES_SCHEMA_VERSION,
  saveRole,
  validateRoleId,
  type AgentRole,
  type ProjectInstructionFile,
} from '../lib/rolesClient';
import { CloseIcon, PlusIcon, RefreshIcon } from './Icons';

interface RolesModalProps {
  projectRoot: string;
  floorRoot: string;
  roles: readonly AgentRole[];
  onRolesChanged: () => Promise<void> | void;
  onClose: () => void;
}

type RolesTab = 'roles' | 'instructions';

interface RoleDraft {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  defaultProvider: string;
  defaultModel: string;
  allowedToolsText: string;
  tagsText: string;
}

const EMPTY_DRAFT: RoleDraft = {
  id: '',
  name: '',
  description: '',
  systemPrompt: '',
  defaultProvider: '',
  defaultModel: '',
  allowedToolsText: '',
  tagsText: '',
};

function draftFromRole(role: AgentRole): RoleDraft {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    systemPrompt: role.systemPrompt,
    defaultProvider: role.defaultProvider ?? '',
    defaultModel: role.defaultModel ?? '',
    allowedToolsText: role.allowedTools.join(', '),
    tagsText: role.tags.join(', '),
  };
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function getErrorText(err: unknown): string {
  return isRoleError(err) ? err.message : formatErrorMessage(err);
}

export function RolesModal({
  projectRoot,
  floorRoot,
  roles,
  onRolesChanged,
  onClose,
}: RolesModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<RolesTab>('roles');
  const [editingRoleId, setEditingRoleId] = useState<string | null>(() =>
    roles[0]?.id ?? null,
  );
  const [isCreating, setIsCreating] = useState<boolean>(roles.length === 0);
  const [draft, setDraft] = useState<RoleDraft>(() =>
    roles[0] ? draftFromRole(roles[0]) : EMPTY_DRAFT,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [instructions, setInstructions] = useState<ProjectInstructionFile[]>([]);
  const [instructionsLoading, setInstructionsLoading] = useState(false);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);
  const instructionsSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  const fetchInstructions = async () => {
    const reqSeq = ++instructionsSeqRef.current;
    setInstructionsLoading(true);
    setInstructionsError(null);
    try {
      const files = await loadProjectInstructions(floorRoot);
      if (mountedRef.current && instructionsSeqRef.current === reqSeq) {
        setInstructions(files);
        setInstructionsLoading(false);
      }
    } catch (err: unknown) {
      if (mountedRef.current && instructionsSeqRef.current === reqSeq) {
        setInstructionsError(getErrorText(err));
        setInstructionsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (tab !== 'instructions') {
      return;
    }
    const reqSeq = ++instructionsSeqRef.current;
    void loadProjectInstructions(floorRoot)
      .then((files) => {
        if (mountedRef.current && instructionsSeqRef.current === reqSeq) {
          setInstructions(files);
          setInstructionsError(null);
          setInstructionsLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (mountedRef.current && instructionsSeqRef.current === reqSeq) {
          setInstructionsError(getErrorText(err));
          setInstructionsLoading(false);
        }
      });
  }, [tab, floorRoot]);

  const handleSelectRole = (role: AgentRole) => {
    setIsCreating(false);
    setEditingRoleId(role.id);
    setDraft(draftFromRole(role));
    setError(null);
    setNotice(null);
  };

  const handleStartNew = () => {
    setIsCreating(true);
    setEditingRoleId(null);
    setDraft(EMPTY_DRAFT);
    setError(null);
    setNotice(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const idValidation = validateRoleId(draft.id);
    if (!idValidation.ok) {
      setError(idValidation.error);
      return;
    }
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError('Informe um nome para a role.');
      return;
    }

    const payload: AgentRole = {
      schemaVersion: ROLES_SCHEMA_VERSION,
      id: idValidation.id,
      name: trimmedName,
      description: draft.description.trim(),
      systemPrompt: draft.systemPrompt,
      defaultProvider: draft.defaultProvider.trim() || null,
      defaultModel: draft.defaultModel.trim() || null,
      allowedTools: parseCsvList(draft.allowedToolsText),
      tags: parseCsvList(draft.tagsText),
    };

    setBusy(true);
    try {
      const saved = await saveRole(projectRoot, payload);
      await onRolesChanged();
      setIsCreating(false);
      setEditingRoleId(saved.id);
      setDraft(draftFromRole(saved));
      setNotice(`Role "${saved.name}" salva.`);
    } catch (err: unknown) {
      setError(getErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!editingRoleId) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await deleteRole(projectRoot, editingRoleId);
      await onRolesChanged();
      const remaining = roles.filter((r) => r.id !== editingRoleId);
      if (remaining[0]) {
        setIsCreating(false);
        setEditingRoleId(remaining[0].id);
        setDraft(draftFromRole(remaining[0]));
      } else {
        setIsCreating(true);
        setEditingRoleId(null);
        setDraft(EMPTY_DRAFT);
      }
      setNotice('Role excluída.');
    } catch (err: unknown) {
      setError(getErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="roles-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="roles-modal"
        onClick={(event) => event.stopPropagation()}
        className="flex h-[560px] max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/10 bg-zinc-900 shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div>
            <h2 id={titleId} className="text-sm font-semibold text-zinc-50">
              Roles &amp; Instruções
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Gerencie perfis portáteis em{' '}
              <span className="font-mono text-zinc-300">.maestrinho/roles/</span>{' '}
              e visualize instruções do repositório.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar Roles & Instruções"
            title="Fechar (Esc)"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Seções de Roles e Instruções"
          className="flex shrink-0 items-center gap-1 border-b border-white/[0.08] px-5 pt-2"
        >
          <button
            type="button"
            role="tab"
            data-testid="roles-tab-roles"
            aria-selected={tab === 'roles'}
            onClick={() => setTab('roles')}
            className={`border-b-2 px-3 pb-2 text-xs font-medium transition focus:outline-none ${
              tab === 'roles'
                ? 'border-zinc-100 text-zinc-50'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Roles ({roles.length})
          </button>
          <button
            type="button"
            role="tab"
            data-testid="roles-tab-instructions"
            aria-selected={tab === 'instructions'}
            onClick={() => {
              setTab('instructions');
              setInstructionsLoading(true);
              setInstructionsError(null);
            }}
            className={`border-b-2 px-3 pb-2 text-xs font-medium transition focus:outline-none ${
              tab === 'instructions'
                ? 'border-zinc-100 text-zinc-50'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Instruções
          </button>
        </div>

        {/* Body */}
        {tab === 'roles' ? (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Sidebar list */}
            <div className="flex w-52 shrink-0 flex-col border-r border-white/[0.08] bg-zinc-950/50">
              <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2">
                <span className="text-[11px] font-medium text-zinc-400">
                  Perfis
                </span>
                <button
                  type="button"
                  data-testid="roles-new-btn"
                  onClick={handleStartNew}
                  aria-label="Nova role"
                  title="Nova role"
                  className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-white/20"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                {roles.length === 0 ? (
                  <p className="px-2 py-3 text-[11px] text-zinc-500">
                    Nenhuma role criada ainda.
                  </p>
                ) : (
                  roles.map((role) => {
                    const selected = !isCreating && editingRoleId === role.id;
                    return (
                      <button
                        key={role.id}
                        type="button"
                        data-testid={`role-item-${role.id}`}
                        onClick={() => handleSelectRole(role)}
                        className={`flex w-full flex-col rounded-md px-2.5 py-1.5 text-left transition ${
                          selected
                            ? 'bg-white/[0.09] text-zinc-50'
                            : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <span className="truncate text-xs font-medium">
                          {role.name}
                        </span>
                        <span className="truncate font-mono text-[10px] text-zinc-500">
                          {role.id}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Editor form */}
            <form
              onSubmit={(event) => void handleSubmit(event)}
              className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4"
            >
              <div className="space-y-3">
                {error && (
                  <p
                    role="alert"
                    data-testid="roles-form-error"
                    className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200"
                  >
                    {error}
                  </p>
                )}
                {notice && (
                  <p
                    data-testid="roles-form-notice"
                    className="rounded-md border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-300"
                  >
                    {notice}
                  </p>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="role-id-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      ID (slug portátil)
                    </label>
                    <input
                      id="role-id-input"
                      data-testid="role-id-input"
                      type="text"
                      value={draft.id}
                      disabled={!isCreating}
                      onChange={(e) => {
                        setDraft((prev) => ({ ...prev, id: e.target.value }));
                        setError(null);
                      }}
                      placeholder="qa-reviewer"
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="role-name-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Nome
                    </label>
                    <input
                      id="role-name-input"
                      data-testid="role-name-input"
                      type="text"
                      value={draft.name}
                      onChange={(e) => {
                        setDraft((prev) => ({ ...prev, name: e.target.value }));
                        setError(null);
                      }}
                      placeholder="QA Reviewer"
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="role-description-input"
                    className="text-[11px] font-medium text-zinc-400"
                  >
                    Descrição
                  </label>
                  <input
                    id="role-description-input"
                    data-testid="role-description-input"
                    type="text"
                    value={draft.description}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    placeholder="Responsabilidades principais da role"
                    className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="role-prompt-input"
                    className="text-[11px] font-medium text-zinc-400"
                  >
                    System prompt
                  </label>
                  <textarea
                    id="role-prompt-input"
                    data-testid="role-prompt-input"
                    rows={5}
                    value={draft.systemPrompt}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        systemPrompt: e.target.value,
                      }))
                    }
                    placeholder="Instruções persistentes aplicadas ao agente..."
                    className="mt-1 w-full resize-none rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="role-provider-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Provider padrão (opcional)
                    </label>
                    <input
                      id="role-provider-input"
                      type="text"
                      value={draft.defaultProvider}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          defaultProvider: e.target.value,
                        }))
                      }
                      placeholder="agy, claude, codex..."
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="role-model-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Modelo padrão (opcional)
                    </label>
                    <input
                      id="role-model-input"
                      type="text"
                      value={draft.defaultModel}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          defaultModel: e.target.value,
                        }))
                      }
                      placeholder="sonnet, opus..."
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="role-tools-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Ferramentas permitidas (vírgula)
                    </label>
                    <input
                      id="role-tools-input"
                      type="text"
                      value={draft.allowedToolsText}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          allowedToolsText: e.target.value,
                        }))
                      }
                      placeholder="read_file, run_command"
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="role-tags-input"
                      className="text-[11px] font-medium text-zinc-400"
                    >
                      Tags (vírgula)
                    </label>
                    <input
                      id="role-tags-input"
                      type="text"
                      value={draft.tagsText}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          tagsText: e.target.value,
                        }))
                      }
                      placeholder="qa, review"
                      className="mt-1 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                <div>
                  {!isCreating && editingRoleId && (
                    <button
                      type="button"
                      data-testid="role-delete-btn"
                      disabled={busy}
                      onClick={() => void handleDelete()}
                      className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-rose-300 transition hover:bg-rose-500/10 disabled:opacity-40"
                    >
                      Excluir
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  data-testid="role-save-btn"
                  disabled={busy}
                  className="rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-white disabled:opacity-40"
                >
                  {isCreating ? 'Criar role' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span
                title={floorRoot}
                className="truncate font-mono text-[10px] text-zinc-500"
              >
                {floorRoot}
              </span>
              <button
                type="button"
                onClick={() => void fetchInstructions()}
                disabled={instructionsLoading}
                aria-label="Recarregar instruções"
                title="Recarregar instruções"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100 disabled:opacity-40"
              >
                <RefreshIcon className="h-3.5 w-3.5" />
              </button>
            </div>

            {instructionsError && (
              <p
                role="alert"
                className="mb-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {instructionsError}
              </p>
            )}

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
              {instructionsLoading ? (
                <p className="text-xs text-zinc-500">Carregando instruções...</p>
              ) : instructions.length === 0 ? (
                <p
                  data-testid="instructions-empty"
                  className="text-xs text-zinc-500"
                >
                  Nenhum arquivo AGENTS.md ou CLAUDE.md encontrado neste Floor.
                </p>
              ) : (
                instructions.map((file) => (
                  <section
                    key={file.fileName}
                    data-testid={`instruction-file-${file.fileName}`}
                    className="rounded-lg border border-white/[0.08] bg-zinc-950/60"
                  >
                    <header className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
                      <span className="font-mono text-xs font-medium text-zinc-100">
                        {file.fileName}
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {file.truncated
                          ? 'somente leitura · truncado (256 KiB)'
                          : 'somente leitura'}
                      </span>
                    </header>
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
                      {file.content}
                    </pre>
                  </section>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
