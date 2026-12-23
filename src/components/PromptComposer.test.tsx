import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrokerSnapshot } from '../lib/brokerClient';
import { readNote } from '../lib/notesClient';
import { terminalSessions } from '../lib/terminalSessions';
import type { CanvasNode } from '../types/workspace';
import { PromptComposer } from './PromptComposer';

vi.mock('../lib/notesClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/notesClient')>();
  return {
    ...actual,
    readNote: vi.fn(),
  };
});

const nodes: CanvasNode[] = [
  {
    id: 'term-dev',
    title: 'Dev',
    kind: 'agent',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    provider: { kind: 'agy', label: 'agy', command: null, args: [], env: {} },
    contentRef: null,
    metadata: {},
  },
  {
    id: 'term-qa',
    title: 'QA',
    kind: 'terminal',
    x: 450,
    y: 0,
    width: 400,
    height: 300,
    provider: { kind: 'shell', label: 'Shell', command: null, args: [], env: {} },
    contentRef: null,
    metadata: {},
  },
  {
    id: 'note-spec',
    title: 'Spec Café',
    kind: 'note',
    x: 900,
    y: 0,
    width: 280,
    height: 200,
    provider: null,
    contentRef: '.maestrinho/notes/spec-cafe.md',
    metadata: {},
  },
];

const snapshotWithGate: BrokerSnapshot = {
  ipcAddr: '\\\\.\\pipe\\maestrinho-test',
  pausedGlobal: false,
  pausedFloors: [],
  pausedCables: [],
  nodeStatuses: {},
  activeNodes: ['term-dev', 'term-qa'],
  messages: [
    {
      id: 'msg-1',
      floorId: 'floor-ground',
      from: 'term-qa',
      to: 'term-dev',
      cableId: 'edge-1',
      type: 'handoff',
      summary: 'Revisar patch crítico',
      artifactPath: '.maestrinho/messages/msg-1.md',
      threadId: 'thread-1',
      hopCount: 1,
      maxHops: 8,
      ackStatus: 'awaitingApproval',
      createdAt: '2026-12-23T00:00:00Z',
      updatedAt: '2026-12-23T00:00:00Z',
    },
  ],
};

describe('PromptComposer', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(readNote).mockReset();
  });

  it('autocompletes @mentions via keyboard and stops Escape from propagating', () => {
    const windowEscape = vi.fn();
    window.addEventListener('keydown', windowEscape);
    try {
      render(
        <PromptComposer
          floorId="floor-ground"
          floorRoot={'D:\\Projeto'}
          nodes={nodes}
          liftedNodeId={null}
          dockedNodeId={null}
          focusedNodeId={null}
          brokerSnapshot={null}
          onRefreshBroker={vi.fn(async () => undefined)}
          onApproveMessage={vi.fn(async () => undefined)}
          onRejectMessage={vi.fn(async () => undefined)}
        />,
      );

      const input = screen.getByLabelText('Prompt Composer') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
      expect(screen.getByTestId('composer-mention-popup')).toBeTruthy();

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByTestId('composer-mention-popup')).toBeNull();
      expect(windowEscape).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: 'leia @spec', selectionStart: 10 } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(input.value).toBe('leia @spec-cafe ');
    } finally {
      window.removeEventListener('keydown', windowEscape);
    }
  });

  it('attaches real @note content and writes sanitized payload to mentioned terminal', async () => {
    vi.mocked(readNote).mockResolvedValue({
      contentRef: '.maestrinho/notes/spec-cafe.md',
      absolutePath: 'D:\\Projeto\\.maestrinho\\notes\\spec-cafe.md',
      content: 'Linha A\nLinha B',
      hash: 'abc',
    });
    const writeSpy = vi
      .spyOn(terminalSessions, 'writeToNode')
      .mockResolvedValue(true);

    render(
      <PromptComposer
        floorId="floor-ground"
        floorRoot={'D:\\Projeto'}
        nodes={nodes}
        liftedNodeId={null}
        dockedNodeId={null}
        focusedNodeId="term-dev"
        brokerSnapshot={null}
        onRefreshBroker={vi.fn(async () => undefined)}
        onApproveMessage={vi.fn(async () => undefined)}
        onRejectMessage={vi.fn(async () => undefined)}
      />,
    );

    const input = screen.getByLabelText('Prompt Composer') as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: '@qa execute @spec-cafe', selectionStart: 22 },
    });
    fireEvent.click(screen.getByLabelText('Enviar prompt'));

    await waitFor(() => {
      expect(readNote).toHaveBeenCalledWith(
        'D:\\Projeto',
        '.maestrinho/notes/spec-cafe.md',
      );
      expect(writeSpy).toHaveBeenCalledWith(
        'term-qa',
        '@qa execute @spec-cafe [nota @spec-cafe (.maestrinho/notes/spec-cafe.md): Linha A Linha B]\r',
      );
    });
    await waitFor(() => {
      expect(input.value).toBe('');
    });
  });

  it('shows gated messages popover and approves/rejects while isolating Escape', async () => {
    const onApprove = vi.fn(async () => undefined);
    const onReject = vi.fn(async () => undefined);
    const onRefresh = vi.fn(async () => undefined);
    const windowEscape = vi.fn();
    window.addEventListener('keydown', windowEscape);

    try {
      render(
        <PromptComposer
          floorId="floor-ground"
          floorRoot={'D:\\Projeto'}
          nodes={nodes}
          liftedNodeId={null}
          dockedNodeId={null}
          focusedNodeId={null}
          brokerSnapshot={snapshotWithGate}
          onRefreshBroker={onRefresh}
          onApproveMessage={onApprove}
          onRejectMessage={onReject}
        />,
      );

      fireEvent.click(screen.getByLabelText('Abrir fila de gate manual'));
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Revisar patch crítico')).toBeTruthy();

      fireEvent.click(screen.getByLabelText('Aprovar mensagem msg-1'));
      await waitFor(() => expect(onApprove).toHaveBeenCalledWith('msg-1'));

      fireEvent.click(screen.getByLabelText('Rejeitar mensagem msg-1'));
      await waitFor(() => expect(onReject).toHaveBeenCalledWith('msg-1'));

      fireEvent.keyDown(screen.getByTestId('composer-gate-popover'), {
        key: 'Escape',
      });
      expect(screen.queryByTestId('composer-gate-popover')).toBeNull();
      expect(windowEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', windowEscape);
    }
  });

  it('aborts writeToNode when Floor switches or component unmounts while readNote is pending', async () => {
    const deferred: {
      resolve?: (value: Awaited<ReturnType<typeof readNote>>) => void;
    } = {};
    vi.mocked(readNote).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    const writeSpy = vi
      .spyOn(terminalSessions, 'writeToNode')
      .mockResolvedValue(true);

    const { rerender } = render(
      <PromptComposer
        floorId="floor-ground"
        floorRoot={'D:\\Projeto'}
        nodes={nodes}
        liftedNodeId={null}
        dockedNodeId={null}
        focusedNodeId="term-dev"
        brokerSnapshot={null}
        onRefreshBroker={vi.fn(async () => undefined)}
        onApproveMessage={vi.fn(async () => undefined)}
        onRejectMessage={vi.fn(async () => undefined)}
      />,
    );

    const input = screen.getByLabelText('Prompt Composer') as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: '@qa leia @spec-cafe', selectionStart: 19 },
    });
    fireEvent.click(screen.getByLabelText('Enviar prompt'));

    await waitFor(() => expect(readNote).toHaveBeenCalledTimes(1));

    // Switch Floor before readNote resolves.
    rerender(
      <PromptComposer
        floorId="floor-feature"
        floorRoot={'D:\\Projeto\\.worktrees\\feature'}
        nodes={nodes}
        liftedNodeId={null}
        dockedNodeId={null}
        focusedNodeId="term-dev"
        brokerSnapshot={null}
        onRefreshBroker={vi.fn(async () => undefined)}
        onApproveMessage={vi.fn(async () => undefined)}
        onRejectMessage={vi.fn(async () => undefined)}
      />,
    );

    deferred.resolve?.({
      contentRef: '.maestrinho/notes/spec-cafe.md',
      absolutePath: 'D:\\Projeto\\.maestrinho\\notes\\spec-cafe.md',
      content: 'Conteúdo stale',
      hash: 'xyz',
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(writeSpy).not.toHaveBeenCalled();
  });
});
