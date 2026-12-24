import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export const FILETREE_CHANGED_EVENT = 'filetree:changed';

export type FileTreeErrorCode =
  | 'invalidPath'
  | 'notFound'
  | 'watcherFailed'
  | 'io';

export interface FileTreeError {
  code: FileTreeErrorCode;
  message: string;
}

export interface FileTreeEntry {
  name: string;
  relativePath: string;
  isDir: boolean;
  size: number;
  extension: string | null;
  hasChildren: boolean;
}

export interface FilePreview {
  relativePath: string;
  content: string;
  truncated: boolean;
  isBinary: boolean;
  size: number;
}

export interface FileTreeChangedEvent {
  watchId: string;
  floorId: string;
  changedPaths: string[];
}

const FILETREE_ERROR_CODES: ReadonlySet<string> = new Set<FileTreeErrorCode>([
  'invalidPath',
  'notFound',
  'watcherFailed',
  'io',
]);

export function isFileTreeError(value: unknown): value is FileTreeError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    FILETREE_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export function formatFileTreeError(err: unknown): string {
  if (isFileTreeError(err)) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  return 'Erro inesperado ao acessar os arquivos do Floor.';
}

export function getParentDir(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const idx = normalized.lastIndexOf('/');
  return idx === -1 ? '' : normalized.slice(0, idx);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export async function listFileTreeDir(
  floorRoot: string,
  relativePath?: string | null,
  showHidden = false,
): Promise<FileTreeEntry[]> {
  return invoke<FileTreeEntry[]>('filetree_list_dir', {
    floorRoot,
    relativePath: relativePath ?? null,
    showHidden,
  });
}

export async function readFilePreview(
  floorRoot: string,
  relativePath: string,
): Promise<FilePreview> {
  return invoke<FilePreview>('filetree_read_preview', {
    floorRoot,
    relativePath,
  });
}

export async function watchFileTree(
  watchId: string,
  floorId: string,
  floorRoot: string,
): Promise<void> {
  return invoke<void>('filetree_watch', {
    watchId,
    floorId,
    floorRoot,
  });
}

export async function unwatchFileTree(watchId: string): Promise<void> {
  return invoke<void>('filetree_unwatch', { watchId });
}

export async function onFileTreeChanged(
  handler: (event: FileTreeChangedEvent) => void,
): Promise<UnlistenFn> {
  return listen<FileTreeChangedEvent>(FILETREE_CHANGED_EVENT, (event) => {
    handler(event.payload);
  });
}
