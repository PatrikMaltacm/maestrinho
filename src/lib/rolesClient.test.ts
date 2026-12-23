import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  deleteRole,
  isRoleError,
  listRoles,
  loadProjectInstructions,
  ROLES_SCHEMA_VERSION,
  saveRole,
  validateRoleId,
  type AgentRole,
} from './rolesClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

const sampleRole: AgentRole = {
  schemaVersion: ROLES_SCHEMA_VERSION,
  id: 'qa-reviewer',
  name: 'QA Reviewer',
  description: 'Revisa PRs',
  systemPrompt: 'Seja rigoroso',
  defaultProvider: 'claude',
  defaultModel: 'sonnet',
  allowedTools: ['read_file'],
  tags: ['qa'],
};

describe('rolesClient', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
  });

  it('valida IDs de role estritamente ([a-z0-9_-], max 64)', () => {
    expect(validateRoleId('qa_reviewer-1')).toEqual({
      ok: true,
      id: 'qa_reviewer-1',
    });
    expect(validateRoleId('').ok).toBe(false);
    expect(validateRoleId('QA').ok).toBe(false);
    expect(validateRoleId('../evil').ok).toBe(false);
    expect(validateRoleId('a'.repeat(65)).ok).toBe(false);
  });

  it('reconhece apenas RoleError estruturado', () => {
    expect(isRoleError({ code: 'invalidRoleId', message: 'ruim' })).toBe(true);
    expect(isRoleError({ code: 'invalidPath', message: 'escape' })).toBe(true);
    expect(isRoleError({ code: 'other', message: 'nope' })).toBe(false);
    expect(isRoleError(null)).toBe(false);
  });

  it('encaminha comandos IPC role_* com payloads camelCase', async () => {
    mockedInvoke
      .mockResolvedValueOnce([sampleRole])
      .mockResolvedValueOnce(sampleRole)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([
        {
          fileName: 'AGENTS.md',
          path: 'C:\\Café\\AGENTS.md',
          content: '# Regras',
          truncated: false,
        },
      ]);

    await expect(listRoles('C:\\Café')).resolves.toEqual([sampleRole]);
    expect(mockedInvoke).toHaveBeenLastCalledWith('role_list', {
      projectRoot: 'C:\\Café',
    });

    await expect(saveRole('C:\\Café', sampleRole)).resolves.toEqual(sampleRole);
    expect(mockedInvoke).toHaveBeenLastCalledWith('role_save', {
      projectRoot: 'C:\\Café',
      role: sampleRole,
    });

    await deleteRole('C:\\Café', 'qa-reviewer');
    expect(mockedInvoke).toHaveBeenLastCalledWith('role_delete', {
      projectRoot: 'C:\\Café',
      roleId: 'qa-reviewer',
    });

    await expect(loadProjectInstructions('C:\\Café')).resolves.toHaveLength(1);
    expect(mockedInvoke).toHaveBeenLastCalledWith(
      'role_load_project_instructions',
      { workdir: 'C:\\Café' },
    );
  });
});
