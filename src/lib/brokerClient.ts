import { invoke } from '@tauri-apps/api/core';
import type { CableEdge, CanvasNode } from '../types/workspace';

export type BrokerErrorCode =
  | 'unauthorized'
  | 'aclDenied'
  | 'invalidPayload'
  | 'invalidPath'
  | 'notFound'
  | 'invalidTransition'
  | 'maxHopsExceeded'
  | 'rateLimited'
  | 'queuePaused'
  | 'corrupted'
  | 'io'
  | 'transportFailed';

export interface BrokerError {
  code: BrokerErrorCode;
  message: string;
}

export type MessageType =
  | 'task'
  | 'handoff'
  | 'review'
  | 'blocked'
  | 'status'
  | 'note';

export type AckStatus =
  | 'awaitingApproval'
  | 'queued'
  | 'delivered'
  | 'acked'
  | 'done'
  | 'rejected';

export type AgentNodeStatus = 'busy' | 'idle' | 'waitingInput' | 'blocked';

export interface MessageEnvelope {
  id: string;
  floorId: string;
  from: string;
  to: string;
  cableId: string;
  type: MessageType;
  summary: string;
  artifactPath: string;
  threadId: string;
  parentMessageId?: string;
  hopCount: number;
  maxHops: number;
  ackStatus: AckStatus;
  createdAt: string;
  updatedAt: string;
}

export interface BrokerInfo {
  ipcAddr: string | null;
}

export interface FloorTopology {
  projectRoot: string;
  floorId: string;
  floorRoot: string;
  nodes: CanvasNode[];
  edges: CableEdge[];
}

export interface BrokerSnapshot {
  ipcAddr: string | null;
  pausedGlobal: boolean;
  pausedFloors: string[];
  pausedCables: string[];
  messages: MessageEnvelope[];
  nodeStatuses: Record<string, AgentNodeStatus>;
  activeNodes: string[];
}

export type PauseScope =
  | { scope: 'global' }
  | { scope: 'floor'; id: string }
  | { scope: 'cable'; id: string };

const BROKER_ERROR_CODES: ReadonlySet<string> = new Set<BrokerErrorCode>([
  'unauthorized',
  'aclDenied',
  'invalidPayload',
  'invalidPath',
  'notFound',
  'invalidTransition',
  'maxHopsExceeded',
  'rateLimited',
  'queuePaused',
  'corrupted',
  'io',
  'transportFailed',
]);

export function isBrokerError(value: unknown): value is BrokerError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    BROKER_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}

export async function syncBrokerTopology(
  topology: FloorTopology,
): Promise<void> {
  return invoke<void>('broker_sync_topology', { topology });
}

export async function getBrokerSnapshot(): Promise<BrokerSnapshot> {
  return invoke<BrokerSnapshot>('broker_snapshot');
}

export async function setBrokerPaused(
  scope: PauseScope,
  paused: boolean,
): Promise<BrokerSnapshot> {
  return invoke<BrokerSnapshot>('broker_set_paused', { scope, paused });
}

export async function approveBrokerMessage(
  messageId: string,
): Promise<MessageEnvelope> {
  return invoke<MessageEnvelope>('broker_approve_message', { messageId });
}

export async function rejectBrokerMessage(
  messageId: string,
): Promise<MessageEnvelope> {
  return invoke<MessageEnvelope>('broker_reject_message', { messageId });
}

export async function getBrokerInfo(): Promise<BrokerInfo> {
  return invoke<BrokerInfo>('broker_info');
}
