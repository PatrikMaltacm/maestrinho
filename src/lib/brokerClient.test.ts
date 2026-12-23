import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  approveBrokerMessage,
  getBrokerInfo,
  getBrokerSnapshot,
  isBrokerError,
  rejectBrokerMessage,
  setBrokerPaused,
  syncBrokerTopology,
  type BrokerSnapshot,
  type MessageEnvelope,
} from './brokerClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

const sampleEnvelope: MessageEnvelope = {
  id: 'msg-1',
  floorId: 'floor-ground',
  from: 'qa',
  to: 'sm',
  cableId: 'e1',
  type: 'handoff',
  summary: 'Bug encontrado',
  artifactPath: '.maestrinho/messages/msg-1.md',
  threadId: 'thread-1',
  hopCount: 0,
  maxHops: 8,
  ackStatus: 'queued',
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
};

const sampleSnapshot: BrokerSnapshot = {
  ipcAddr: '\\\\.\\pipe\\maestrinho-1234',
  pausedGlobal: false,
  pausedFloors: [],
  pausedCables: [],
  messages: [sampleEnvelope],
  nodeStatuses: { qa: 'idle' },
  activeNodes: ['qa'],
};

describe('brokerClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reconhece apenas erros estruturados BrokerError', () => {
    expect(isBrokerError({ code: 'aclDenied', message: 'sem cabo' })).toBe(true);
    expect(isBrokerError({ code: 'maxHopsExceeded', message: 'loop' })).toBe(true);
    expect(isBrokerError({ code: 'other', message: 'nope' })).toBe(false);
    expect(isBrokerError(null)).toBe(false);
  });

  it('encaminha comandos IPC broker_* com payloads esperados', async () => {
    mockedInvoke.mockResolvedValueOnce(undefined);
    await syncBrokerTopology({
      projectRoot: 'D:\\Repo',
      floorId: 'floor-ground',
      floorRoot: 'D:\\Repo',
      nodes: [],
      edges: [],
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_sync_topology', {
      topology: {
        projectRoot: 'D:\\Repo',
        floorId: 'floor-ground',
        floorRoot: 'D:\\Repo',
        nodes: [],
        edges: [],
      },
    });

    mockedInvoke.mockResolvedValueOnce(sampleSnapshot);
    await expect(getBrokerSnapshot()).resolves.toEqual(sampleSnapshot);
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_snapshot');

    mockedInvoke.mockResolvedValueOnce({ ...sampleSnapshot, pausedGlobal: true });
    await setBrokerPaused({ scope: 'global' }, true);
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_set_paused', {
      scope: { scope: 'global' },
      paused: true,
    });

    mockedInvoke.mockResolvedValueOnce(sampleEnvelope);
    await expect(approveBrokerMessage('msg-1')).resolves.toEqual(sampleEnvelope);
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_approve_message', {
      messageId: 'msg-1',
    });

    mockedInvoke.mockResolvedValueOnce({
      ...sampleEnvelope,
      ackStatus: 'rejected',
    });
    await rejectBrokerMessage('msg-1');
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_reject_message', {
      messageId: 'msg-1',
    });

    mockedInvoke.mockResolvedValueOnce({ ipcAddr: sampleSnapshot.ipcAddr });
    await expect(getBrokerInfo()).resolves.toEqual({
      ipcAddr: sampleSnapshot.ipcAddr,
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('broker_info');
  });
});
