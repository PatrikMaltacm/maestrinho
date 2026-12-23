import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  NOTE_UPDATED_EVENT,
  createNote,
  isNoteError,
  listenNoteUpdated,
  readNote,
  unwatchNote,
  watchNote,
  writeNote,
  type NoteDocument,
  type NoteUpdatedEvent,
} from './notesClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedListen = vi.mocked(listen);

const sampleDoc: NoteDocument = {
  contentRef: '.maestrinho/notes/plano.md',
  absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
  content: '# Plano\n',
  hash: 'abc-8',
};

describe('notesClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reconhece apenas erros estruturados NoteError', () => {
    expect(isNoteError({ code: 'invalidPath', message: 'escape' })).toBe(true);
    expect(isNoteError({ code: 'other', message: 'nope' })).toBe(false);
    expect(isNoteError(null)).toBe(false);
  });

  it('encaminha note_create, note_read, note_write, note_watch e note_unwatch', async () => {
    mockedInvoke.mockResolvedValueOnce(sampleDoc);
    await expect(createNote('D:\\Repo', 'Plano')).resolves.toEqual(sampleDoc);
    expect(mockedInvoke).toHaveBeenLastCalledWith('note_create', {
      floorRoot: 'D:\\Repo',
      title: 'Plano',
      initialContent: null,
    });

    mockedInvoke.mockResolvedValueOnce(sampleDoc);
    await expect(readNote('D:\\Repo', sampleDoc.contentRef)).resolves.toEqual(
      sampleDoc,
    );

    mockedInvoke.mockResolvedValueOnce(sampleDoc);
    await expect(
      writeNote('D:\\Repo', sampleDoc.contentRef, '# Novo\n'),
    ).resolves.toEqual(sampleDoc);

    mockedInvoke.mockResolvedValueOnce(undefined);
    await watchNote({
      watchId: 'n1',
      floorId: 'floor-ground',
      floorRoot: 'D:\\Repo',
      contentRef: sampleDoc.contentRef,
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('note_watch', {
      watchId: 'n1',
      floorId: 'floor-ground',
      floorRoot: 'D:\\Repo',
      contentRef: sampleDoc.contentRef,
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await unwatchNote('n1');
    expect(mockedInvoke).toHaveBeenLastCalledWith('note_unwatch', {
      watchId: 'n1',
    });

    const received: NoteUpdatedEvent[] = [];
    const unlistenMock = vi.fn();
    mockedListen.mockImplementationOnce(async (eventName, cb) => {
      expect(eventName).toBe(NOTE_UPDATED_EVENT);
      cb({
        event: NOTE_UPDATED_EVENT,
        id: 1,
        payload: {
          watchId: 'n1',
          floorId: 'floor-ground',
          contentRef: sampleDoc.contentRef,
          content: '# Ext',
          hash: 'def-5',
        },
      });
      return unlistenMock;
    });

    const unlisten = await listenNoteUpdated((payload) => received.push(payload));
    expect(received).toHaveLength(1);
    expect(received[0]?.content).toBe('# Ext');
    unlisten();
  });
});
