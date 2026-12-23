import { invoke } from '@tauri-apps/api/core';

export const ROLES_SCHEMA_VERSION = 1 as const;
export const ROLES_DIR_NAME = 'roles' as const;
export const MAX_ROLE_ID_LEN = 64 as const;
export const MAX_INSTRUCTION_FILE_BYTES = 256 * 1024;

export type RoleErrorCode =
  | 'invalidProjectRoot'
  | 'invalidRoleId'
  | 'invalidPath'
  | 'notFound'
  | 'corrupted'
  | 'unsupportedSchemaVersion'
  | 'validation'
  | 'io';

export interface RoleError {
  code: RoleErrorCode;
  message: string;
}

export interface AgentRole {
  schemaVersion: number;
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  defaultProvider: string | null;
  defaultModel: string | null;
  allowedTools: string[];
  tags: string[];
}

export interface ProjectInstructionFile {
  fileName: string;
  path: string;
  content: string;
  truncated: boolean;
}

const ROLE_ERROR_CODES: ReadonlySet<string> = new Set<RoleErrorCode>([
  'invalidProjectRoot',
  'invalidRoleId',
  'invalidPath',
  'notFound',
  'corrupted',
  'unsupportedSchemaVersion',
  'validation',
  'io',
]);

const ROLE_ID_REGEX = /^[a-z0-9_-]+$/;

export function isRoleError(value: unknown): value is RoleError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    ROLE_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export function validateRoleId(
  rawId: string,
): { ok: true; id: string } | { ok: false; error: string } {
  const id = rawId.trim();
  if (!id) {
    return { ok: false, error: 'Informe um ID para a role.' };
  }
  if (id.length > MAX_ROLE_ID_LEN) {
    return {
      ok: false,
      error: `O ID deve ter no máximo ${MAX_ROLE_ID_LEN} caracteres.`,
    };
  }
  if (!ROLE_ID_REGEX.test(id)) {
    return {
      ok: false,
      error: 'Use apenas letras minúsculas, números, "-" ou "_".',
    };
  }
  return { ok: true, id };
}

export async function listRoles(projectRoot: string): Promise<AgentRole[]> {
  return invoke<AgentRole[]>('role_list', { projectRoot });
}

export async function saveRole(
  projectRoot: string,
  role: AgentRole,
): Promise<AgentRole> {
  return invoke<AgentRole>('role_save', { projectRoot, role });
}

export async function deleteRole(
  projectRoot: string,
  roleId: string,
): Promise<void> {
  return invoke<void>('role_delete', { projectRoot, roleId });
}

export async function loadProjectInstructions(
  workdir: string,
): Promise<ProjectInstructionFile[]> {
  return invoke<ProjectInstructionFile[]>('role_load_project_instructions', {
    workdir,
  });
}
