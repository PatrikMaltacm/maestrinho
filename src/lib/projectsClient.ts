import { invoke } from '@tauri-apps/api/core';

export const PROJECTS_SCHEMA_VERSION = 1;
export const MAX_PROJECT_NAME_LENGTH = 120;

export interface ProjectEntry {
  id: string;
  name: string;
  projectRoot: string;
  lastOpenedAt: string;
}

export interface ProjectRegistry {
  schemaVersion: number;
  activeProjectId: string | null;
  projects: ProjectEntry[];
}

export async function listProjects(): Promise<ProjectRegistry> {
  return invoke<ProjectRegistry>('projects_list');
}

export async function upsertProject(
  projectRoot: string,
  name: string,
): Promise<ProjectRegistry> {
  return invoke<ProjectRegistry>('projects_upsert', { projectRoot, name });
}

export async function setActiveProject(
  projectId: string | null,
): Promise<ProjectRegistry> {
  return invoke<ProjectRegistry>('projects_set_active', { projectId });
}

export async function removeProject(
  projectId: string,
): Promise<ProjectRegistry> {
  return invoke<ProjectRegistry>('projects_remove', { projectId });
}

export function extractFolderBasename(projectRoot: string): string {
  const cleaned = projectRoot.trim().replace(/[\\/]+$/, '');
  if (!cleaned) {
    return '';
  }
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function validateProjectName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) {
    return 'Informe o nome do projeto.';
  }
  if (hasControlChars(trimmed)) {
    return 'O nome do projeto não pode conter caracteres de controle.';
  }
  if (trimmed.length > MAX_PROJECT_NAME_LENGTH) {
    return `O nome do projeto deve ter no máximo ${MAX_PROJECT_NAME_LENGTH} caracteres.`;
  }
  return null;
}
