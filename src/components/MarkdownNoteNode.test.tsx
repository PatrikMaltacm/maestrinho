import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MarkdownNoteNode, NOTE_SAVE_DEBOUNCE_MS } from './MarkdownNoteNode';
import * as notesClient from '../lib/notesClient';
import type { CanvasNode, Floor } from '../types/workspace';

vi.mock('../lib/notesClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/notesClient')>(
    '../lib/notesClient',
  );
  return {
    ...actual,
    readNote: vi.fn(),
    writeNote: vi.fn(),
    watchNote: vi.fn(),
    unwatchNote: vi.fn(),
    listenNoteUpdated: vi.fn(),
  };
});

const mockedRead = vi.mocked(notesClient.readNote);
const mockedWrite = vi.mocked(notesClient.writeNote);
const mockedWatch = vi.mocked(notesClient.watchNote);
const mockedUnwatch = vi.mocked(notesClient.unwatchNote);
const mockedListen = vi.mocked(notesClient.listenNoteUpdated);

const floor: Floor = {
  id: 'floor-ground',
  name: 'Ground Floor',
  kind: 'ground',
  workdir: '.',
  branch: 'main',
  camera: { x: 0, y: 0, zoom: 1 },
  nodes: [],
  edges: [],
};

const noteNode: CanvasNode = {
  id: 'note-1',
  title: 'Plano',
  kind: 'note',
  x: 0,
  y: 0,
  width: 320,
  height: 240,
  provider: null,
  contentRef: '.maestrinho/notes/plano.md',
  metadata: {},
};

describe('MarkdownNoteNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedWatch.mockResolvedValue(undefined);
    mockedUnwatch.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('carrega, salva com debounce, alterna preview e protege edicao contra conflito externo', async () => {
    vi.useFakeTimers();
    const listenerRef: {
      cb: ((event: notesClient.NoteUpdatedEvent) => void) | null;
    } = { cb: null };

    mockedRead.mockResolvedValueOnce({
      contentRef: '.maestrinho/notes/plano.md',
      absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
      content: '# Inicial',
      hash: 'h1',
    });
    mockedWrite.mockResolvedValueOnce({
      contentRef: '.maestrinho/notes/plano.md',
      absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
      content: '# Editado pela UI',
      hash: 'h2',
    });
    mockedListen.mockImplementationOnce(async (cb) => {
      listenerRef.cb = cb;
      return () => undefined;
    });

    render(
      <MarkdownNoteNode
        projectRoot={'D:\\Repo'}
        floor={floor}
        node={noteNode}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const editor = screen.getByLabelText('Editor da nota Plano');
    expect(editor).toHaveValue('# Inicial');
    expect(screen.getByTestId('note-node-note-1')).toHaveAttribute(
      'data-note-input',
      'true',
    );

    // Atualização externa quando limpo atualiza diretamente.
    act(() => {
      listenerRef.cb?.({
        watchId: 'note-1',
        floorId: 'floor-ground',
        contentRef: '.maestrinho/notes/plano.md',
        content: '# Atualizado pelo agente',
        hash: 'h-ext-1',
      });
    });
    expect(editor).toHaveValue('# Atualizado pelo agente');

    // Edição local marca dirty e gera conflito se agente alterar antes de salvar.
    fireEvent.change(editor, { target: { value: '# Editado pela UI' } });
    expect(screen.getByTestId('note-status-note-1')).toHaveAttribute(
      'aria-label',
      'Não salvo',
    );

    act(() => {
      listenerRef.cb?.({
        watchId: 'note-1',
        floorId: 'floor-ground',
        contentRef: '.maestrinho/notes/plano.md',
        content: '# Conflito externo',
        hash: 'h-ext-2',
      });
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Arquivo alterado externamente no disco.',
    );
    expect(editor).toHaveValue('# Editado pela UI');

    // Salva após debounce mantendo a versão da UI.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTE_SAVE_DEBOUNCE_MS);
    });
    expect(mockedWrite).toHaveBeenCalledWith(
      'D:\\Repo',
      '.maestrinho/notes/plano.md',
      '# Editado pela UI',
    );

    // Toggle para Preview.
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Editado pela UI')).toBeInTheDocument();
  });

  it('chama unlisten se desmontar enquanto listenNoteUpdated esta pendente', async () => {
    const unlistenSpy = vi.fn();
    const pending: {
      resolve: ((fn: () => void) => void) | null;
    } = { resolve: null };

    mockedRead.mockResolvedValueOnce({
      contentRef: '.maestrinho/notes/plano.md',
      absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
      content: '# A',
      hash: 'ha',
    });
    mockedListen.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );

    const { unmount } = render(
      <MarkdownNoteNode
        projectRoot={'D:\\Repo'}
        floor={floor}
        node={noteNode}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    unmount();
    await act(async () => {
      pending.resolve?.(unlistenSpy);
      await Promise.resolve();
    });

    expect(unlistenSpy).toHaveBeenCalledTimes(1);
    expect(mockedWatch).not.toHaveBeenCalled();
  });

  it('faz flush no unmount e impede writeNote antigo de limpar dirty de edicao mais nova', async () => {
    vi.useFakeTimers();
    const firstWrite: {
      resolve: ((doc: notesClient.NoteDocument) => void) | null;
    } = { resolve: null };

    mockedRead.mockResolvedValueOnce({
      contentRef: '.maestrinho/notes/plano.md',
      absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
      content: '# v0',
      hash: 'h0',
    });
    mockedListen.mockResolvedValueOnce(() => undefined);
    mockedWrite
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            firstWrite.resolve = resolve;
          }),
      )
      .mockResolvedValueOnce({
        contentRef: '.maestrinho/notes/plano.md',
        absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
        content: '# v2',
        hash: 'h2',
      });

    const { unmount } = render(
      <MarkdownNoteNode
        projectRoot={'D:\\Repo'}
        floor={floor}
        node={noteNode}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const editor = screen.getByLabelText('Editor da nota Plano');
    fireEvent.change(editor, { target: { value: '# v1' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTE_SAVE_DEBOUNCE_MS);
    });
    expect(mockedWrite).toHaveBeenCalledTimes(1);

    // Usuário digita v2 enquanto write de v1 ainda está pendente.
    fireEvent.change(editor, { target: { value: '# v2' } });
    await act(async () => {
      firstWrite.resolve?.({
        contentRef: '.maestrinho/notes/plano.md',
        absolutePath: 'D:\\Repo\\.maestrinho\\notes\\plano.md',
        content: '# v1',
        hash: 'h1',
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId('note-status-note-1')).toHaveAttribute(
      'aria-label',
      'Não salvo',
    );

    // Desmontar com timer de v2 pendente deve fazer flush imediato de v2.
    unmount();
    expect(mockedWrite).toHaveBeenCalledTimes(2);
    expect(mockedWrite).toHaveBeenLastCalledWith(
      'D:\\Repo',
      '.maestrinho/notes/plano.md',
      '# v2',
    );
  });
});
