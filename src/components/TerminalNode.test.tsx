import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TerminalNode } from './TerminalNode';
import * as providersClient from '../lib/providersClient';
import { terminalSessions } from '../lib/terminalSessions';
import type { CanvasNode, Floor } from '../types/workspace';

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class MockWebglAddon {
    onContextLoss = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock('../lib/providersClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/providersClient')>(
    '../lib/providersClient',
  );
  return {
    ...actual,
    resolveProviderLaunch: vi.fn(),
    resolveProviderLogin: vi.fn(),
  };
});

const mockedResolveLaunch = vi.mocked(providersClient.resolveProviderLaunch);
const mockedResolveLogin = vi.mocked(providersClient.resolveProviderLogin);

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

const agyNode: CanvasNode = {
  id: 'node-agy-1',
  title: 'agy 1',
  kind: 'agent',
  x: 0,
  y: 0,
  width: 540,
  height: 340,
  provider: {
    kind: 'agy',
    label: 'Antigravity CLI',
    command: null,
    args: [],
    env: {},
  },
  contentRef: null,
  metadata: {},
};

describe('TerminalNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(terminalSessions, 'getOrCreate').mockImplementation((nodeId, floorId) => ({
      nodeId,
      floorId,
      host: document.createElement('div'),
      terminal: {
        cols: 80,
        rows: 24,
        open: vi.fn(),
        write: vi.fn(),
        focus: vi.fn(),
        onData: vi.fn(() => ({ dispose: vi.fn() })),
        dispose: vi.fn(),
        loadAddon: vi.fn(),
      },
      fitAddon: { fit: vi.fn(), dispose: vi.fn() },
      sessionId: 'pty-1',
      status: 'running',
      exitCode: null,
      error: null,
      lastCols: 80,
      lastRows: 24,
      spawnEpoch: 0,
      webglDisabled: true,
      resizeTimer: null,
      dataDisposable: null,
      listeners: new Set(),
    }));
    vi.spyOn(terminalSessions, 'get').mockReturnValue(undefined);
    vi.spyOn(terminalSessions, 'subscribe').mockReturnValue(() => undefined);
    vi.spyOn(terminalSessions, 'ensureStarted').mockResolvedValue(undefined);
    vi.spyOn(terminalSessions, 'restartWithRequest').mockImplementation(
      async (_nodeId, _floorId, buildRequest) => {
        await buildRequest();
      },
    );
  });

  it('exibe badge deslogado e dispara agy login no cwd do Floor ativo', async () => {
    mockedResolveLogin.mockResolvedValueOnce({
      providerId: 'agy',
      command: 'C:\\bin\\agy.exe',
      args: ['login'],
      cwd: 'D:\\Projetos\\Café',
      env: {},
    });
    mockedResolveLaunch.mockResolvedValue({
      providerId: 'agy',
      command: 'C:\\bin\\agy.exe',
      args: [],
      cwd: 'D:\\Projetos\\Café',
      env: {},
    });

    render(
      <TerminalNode
        projectRoot={'D:\\Projetos\\Café'}
        floor={floor}
        node={agyNode}
        zoom={1}
        isVisible
        isLifted={false}
        isDocked={false}
        providers={[
          {
            id: 'agy',
            kind: 'agy',
            label: 'Antigravity CLI',
            installed: true,
            executablePath: 'C:\\bin\\agy.exe',
            supportsLogin: true,
            supportsModelFlag: true,
            status: { state: 'unauthenticated' },
          },
        ]}
        providersLoading={false}
        onRefreshProviders={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-node-node-agy-1')).toHaveAttribute(
      'data-terminal-input',
      'true',
    );
    expect(screen.getByTestId('agy-status-badge')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('agy: Deslogado'),
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Fazer login (agy login)' }),
    );
    await waitFor(() => {
      expect(mockedResolveLogin).toHaveBeenCalledWith(
        'agy',
        'D:\\Projetos\\Café',
      );
    });
  });
});
