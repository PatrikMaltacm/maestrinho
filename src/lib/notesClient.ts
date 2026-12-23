import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export const NOTE_UPDATED_EVENT = 'note:updated' as const;

export type NoteErrorCode =
  | 'invalidRoot'
  | 'invalidPath'
  | 'notFound'
  | 'alreadyExists'
  | 'watcherFailed'
  | 'io';

export interface NoteError {
  code: NoteErrorCode;
  message: string;
}

export interface NoteDocument {
  contentRef: string;
  absolutePath: string;
  content: string;
  hash: string;
}

export interface NoteUpdatedEvent {
  watchId: string;
  floorId: string;
  contentRef: string;
  content: string;
  hash: string;
}

const NOTE_ERROR_CODES: ReadonlySet<string> = new Set<NoteErrorCode>([
  'invalidRoot',
  'invalidPath',
  'notFound',
  'alreadyExists',
  'watcherFailed',
  'io',
]);

export function isNoteError(value: unknown): value is NoteError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    NOTE_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export function sanitizeSafeUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export async function readNote(
  floorRoot: string,
  contentRef: string,
): Promise<NoteDocument> {
  return invoke<NoteDocument>('note_read', { floorRoot, contentRef });
}

export async function writeNote(
  floorRoot: string,
  contentRef: string,
  content: string,
): Promise<NoteDocument> {
  return invoke<NoteDocument>('note_write', {
    floorRoot,
    contentRef,
    content,
  });
}

export async function createNote(
  floorRoot: string,
  title: string,
  initialContent?: string,
): Promise<NoteDocument> {
  return invoke<NoteDocument>('note_create', {
    floorRoot,
    title,
    initialContent: initialContent ?? null,
  });
}

export async function watchNote(params: {
  watchId: string;
  floorId: string;
  floorRoot: string;
  contentRef: string;
}): Promise<void> {
  return invoke<void>('note_watch', params);
}

export async function unwatchNote(watchId: string): Promise<void> {
  return invoke<void>('note_unwatch', { watchId });
}

export async function listenNoteUpdated(
  handler: (event: NoteUpdatedEvent) => void,
): Promise<UnlistenFn> {
  return listen<NoteUpdatedEvent>(NOTE_UPDATED_EVENT, (event) => {
    handler(event.payload);
  });
}
