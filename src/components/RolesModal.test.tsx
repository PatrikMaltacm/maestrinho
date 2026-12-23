import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RolesModal } from './RolesModal';
import {
  deleteRole,
  loadProjectInstructions,
  ROLES_SCHEMA_VERSION,
  saveRole,
  type AgentRole,
} from '../lib/rolesClient';

vi.mock('../lib/rolesClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/rolesClient')>();
  return {
    ...actual,
    saveRole: vi.fn(),
    deleteRole: vi.fn(),
    loadProjectInstructions: vi.fn(),
  };
});

const mockedSaveRole = vi.mocked(saveRole);
const mockedDeleteRole = vi.mocked(deleteRole);
const mockedLoadInstructions = vi.mocked(loadProjectInstructions);

const existingRole: AgentRole = {
  schemaVersion: ROLES_SCHEMA_VERSION,
  id: 'qa-senior',
  name: 'QA Senior',
  description: 'Auditoria técnica',
  systemPrompt: 'Revise com rigor.',
  defaultProvider: 'claude',
  defaultModel: 'sonnet',
  allowedTools: ['read_file', 'run_command'],
  tags: ['qa'],
};

describe('RolesModal', () => {
  beforeEach(() => {
    mockedSaveRole.mockReset();
    mockedDeleteRole.mockReset();
    mockedLoadInstructions.mockReset();
  });

  it('cria, edita e exclui roles com validacao de ID', async () => {
    const onRolesChanged = vi.fn(async () => undefined);
    const onClose = vi.fn();
    mockedSaveRole.mockImplementation(async (_root, role) => role);
    mockedDeleteRole.mockResolvedValue(undefined);

    render(
      <RolesModal
        projectRoot={'C:\\Projetos\\Área Café'}
        floorRoot={'C:\\Projetos\\Área Café'}
        roles={[existingRole]}
        onRolesChanged={onRolesChanged}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    expect(
      (screen.getByTestId('role-id-input') as HTMLInputElement).value,
    ).toBe('qa-senior');

    // Criar nova role e validar ID inválido primeiro
    fireEvent.click(screen.getByTestId('roles-new-btn'));
    fireEvent.change(screen.getByTestId('role-id-input'), {
      target: { value: 'ID INVÁLIDO' },
    });
    fireEvent.change(screen.getByTestId('role-name-input'), {
      target: { value: 'Dev Core' },
    });
    fireEvent.click(screen.getByTestId('role-save-btn'));
    expect(screen.getByTestId('roles-form-error')).toBeInTheDocument();
    expect(mockedSaveRole).not.toHaveBeenCalled();

    // Corrigir ID e salvar
    fireEvent.change(screen.getByTestId('role-id-input'), {
      target: { value: 'dev-core' },
    });
    fireEvent.change(screen.getByTestId('role-prompt-input'), {
      target: { value: 'Implemente testes.' },
    });
    fireEvent.click(screen.getByTestId('role-save-btn'));

    await waitFor(() => {
      expect(mockedSaveRole).toHaveBeenCalledWith(
        'C:\\Projetos\\Área Café',
        expect.objectContaining({
          id: 'dev-core',
          name: 'Dev Core',
          systemPrompt: 'Implemente testes.',
        }),
      );
    });
    expect(onRolesChanged).toHaveBeenCalledTimes(1);

    // Excluir role
    fireEvent.click(screen.getByTestId('role-delete-btn'));
    await waitFor(() => {
      expect(mockedDeleteRole).toHaveBeenCalledWith(
        'C:\\Projetos\\Área Café',
        'dev-core',
      );
    });
  });

  it('exibe AGENTS.md e CLAUDE.md somente leitura na aba Instrucoes (incluindo aviso de truncamento)', async () => {
    mockedLoadInstructions.mockResolvedValueOnce([
      {
        fileName: 'AGENTS.md',
        path: 'C:\\Repo\\AGENTS.md',
        content: '# Regras do Repositório',
        truncated: true,
      },
      {
        fileName: 'CLAUDE.md',
        path: 'C:\\Repo\\CLAUDE.md',
        content: '# Instruções Claude Café',
        truncated: false,
      },
    ]);

    render(
      <RolesModal
        projectRoot="C:\\Repo"
        floorRoot="C:\\Repo"
        roles={[]}
        onRolesChanged={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('roles-tab-instructions'));

    await waitFor(() => {
      expect(screen.getByTestId('instruction-file-AGENTS.md')).toBeInTheDocument();
    });
    expect(screen.getByTestId('instruction-file-AGENTS.md')).toHaveTextContent(
      'truncado (256 KiB)',
    );
    expect(screen.getByTestId('instruction-file-CLAUDE.md')).toHaveTextContent(
      'Instruções Claude Café',
    );
  });

  it('mostra estado vazio quando AGENTS.md/CLAUDE.md nao existem e fecha com Escape', async () => {
    const onClose = vi.fn();
    mockedLoadInstructions.mockResolvedValueOnce([]);

    render(
      <RolesModal
        projectRoot="C:\\Repo"
        floorRoot="C:\\Repo"
        roles={[]}
        onRolesChanged={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByTestId('roles-tab-instructions'));
    await waitFor(() => {
      expect(screen.getByTestId('instructions-empty')).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('descarta resposta obsoleta ao recarregar instrucoes manualmente', async () => {
    let resolveFirst: ((val: Awaited<ReturnType<typeof loadProjectInstructions>>) => void) | undefined;
    let resolveSecond: ((val: Awaited<ReturnType<typeof loadProjectInstructions>>) => void) | undefined;

    mockedLoadInstructions
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { rerender } = render(
      <RolesModal
        projectRoot={'C:\\Repo'}
        floorRoot={'C:\\Repo'}
        roles={[]}
        onRolesChanged={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('roles-tab-instructions'));
    rerender(
      <RolesModal
        projectRoot={'C:\\Repo'}
        floorRoot={'C:\\Repo-B'}
        roles={[]}
        onRolesChanged={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Second request resolves first with fresh content.
    resolveSecond?.([
      {
        fileName: 'AGENTS.md',
        path: 'C:\\Repo\\AGENTS.md',
        content: 'conteudo novo',
        truncated: false,
      },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId('instruction-file-AGENTS.md')).toHaveTextContent(
        'conteudo novo',
      );
    });

    // First stale request resolves later and must NOT overwrite fresh content.
    resolveFirst?.([
      {
        fileName: 'AGENTS.md',
        path: 'C:\\Repo\\AGENTS.md',
        content: 'conteudo obsoleto',
        truncated: false,
      },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId('instruction-file-AGENTS.md')).toHaveTextContent(
        'conteudo novo',
      );
    });
  });
});
