import { isFloorError, type WorktreeInfo } from './floorsClient';
import { isWorkspaceError, type Floor } from '../types/workspace';

export const GROUND_FLOOR_ID = 'floor-ground' as const;

export function slugifyFloorName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildWorktreeRelativePath(slugSource: string): string {
  const slug = slugifyFloorName(slugSource) || 'novo-floor';
  return `.worktrees/${slug}`;
}

export function buildFloorId(
  branchOrName: string,
  existingIds: readonly string[],
): string {
  const slug = slugifyFloorName(branchOrName) || 'floor';
  const base = `floor-${slug}`;
  const used = new Set(existingIds);
  if (!used.has(base)) {
    return base;
  }

  let index = 2;
  while (used.has(`${base}-${index}`)) {
    index += 1;
  }
  return `${base}-${index}`;
}

function isAbsolutePath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/');
}

export function resolveFloorCwd(projectRoot: string, workdir: string): string {
  if (!workdir || workdir === '.') {
    return projectRoot;
  }
  if (isAbsolutePath(workdir)) {
    return workdir;
  }

  const sep = projectRoot.includes('\\') ? '\\' : '/';
  const trimmedRoot = projectRoot.replace(/[\\/]+$/, '');
  const normalizedRel = workdir
    .replace(/^\.[\\/]/, '')
    .replace(/[\\/]+/g, sep);
  return `${trimmedRoot}${sep}${normalizedRel}`;
}

export function normalizePathForCompare(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/^\/\/\?\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export type FloorWorktreeStatus =
  | 'ok'
  | 'locked'
  | 'prunable'
  | 'missing'
  | 'unknown';

export function getFloorWorktreeStatus(
  floor: Floor,
  projectRoot: string,
  worktrees: readonly WorktreeInfo[],
): FloorWorktreeStatus {
  if (worktrees.length === 0) {
    return 'unknown';
  }

  const resolved = normalizePathForCompare(
    resolveFloorCwd(projectRoot, floor.workdir),
  );
  const match = worktrees.find(
    (wt) => normalizePathForCompare(wt.path) === resolved,
  );
  if (!match) {
    return floor.kind === 'ground' ? 'ok' : 'missing';
  }
  if (match.prunable) {
    return 'prunable';
  }
  if (match.locked) {
    return 'locked';
  }
  return 'ok';
}

export function validateGitRefClient(
  value: string,
  label: string,
): string | null {
  if (!value.trim() || value !== value.trim()) {
    return `${label} não pode ser vazio nem ter espaços nas extremidades.`;
  }
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/')) {
    return `${label} inválido: não pode começar com '-' ou '/'.`;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return `${label} contém caracteres de controle inválidos.`;
    }
  }
  if (
    value.includes('..') ||
    value.includes('@{') ||
    value.includes('//') ||
    /[\s~^:\\*?[\]]/.test(value)
  ) {
    return `${label} contém caracteres inválidos para branch/ref Git.`;
  }
  return null;
}

export function validateCreateFloorInput(input: {
  name: string;
  branch: string;
  baseRef: string;
}): string | null {
  if (!input.name.trim()) {
    return 'Informe um nome para o Floor.';
  }
  const branchErr = validateGitRefClient(input.branch.trim(), 'Branch');
  if (branchErr) {
    return branchErr;
  }
  if (input.baseRef.trim()) {
    const baseErr = validateGitRefClient(input.baseRef.trim(), 'Branch base');
    if (baseErr) {
      return baseErr;
    }
  }
  return null;
}

export function formatErrorMessage(err: unknown): string {
  if (isWorkspaceError(err)) {
    return err.message;
  }
  if (isFloorError(err)) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  return 'Ocorreu um erro inesperado.';
}
