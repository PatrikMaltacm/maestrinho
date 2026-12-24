export const WORKSPACE_SCHEMA_VERSION = 1 as const;
export const MAESTRINHO_DIR_NAME = '.maestrinho' as const;
export const WORKSPACE_FILE_NAME = 'workspace.json' as const;

export type WorkspaceErrorCode =
  | 'invalidProjectRoot'
  | 'invalidPath'
  | 'notFound'
  | 'corrupted'
  | 'unsupportedSchemaVersion'
  | 'validation'
  | 'io';

export interface WorkspaceError {
  code: WorkspaceErrorCode;
  message: string;
}

export type ProviderKind =
  | 'agy'
  | 'claudeCode'
  | 'codex'
  | 'geminiCli'
  | 'openCode'
  | 'shell'
  | 'custom';

export interface ProviderConfig {
  kind: ProviderKind;
  label: string;
  command: string | null;
  args: string[];
  env: Record<string, string>;
}

export type NodeKind = 'terminal' | 'agent' | 'note';

export interface CanvasNode {
  id: string;
  title: string;
  kind: NodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  provider: ProviderConfig | null;
  contentRef: string | null;
  roleId?: string | null;
  metadata: Record<string, string>;
}

export type CableKind = 'data' | 'control';

export interface CableEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  kind: CableKind;
  label: string | null;
  enabled: boolean;
  bidirectional: boolean;
  manualGate: boolean;
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export type BandColor =
  | 'zinc'
  | 'emerald'
  | 'sky'
  | 'amber'
  | 'violet'
  | 'rose';

export interface Band {
  id: string;
  title: string;
  color: BandColor | (string & {});
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
  nodeIds: string[];
}

export type FloorKind = 'ground' | 'worktree';

export interface Floor {
  id: string;
  name: string;
  kind: FloorKind;
  workdir: string;
  branch: string | null;
  camera: CameraState;
  nodes: CanvasNode[];
  edges: CableEdge[];
  bands?: Band[];
}

export interface Workspace {
  schemaVersion: number;
  id: string;
  name: string;
  projectRoot: string;
  activeFloorId: string;
  floors: Floor[];
  createdAt: string;
  updatedAt: string;
}

const WORKSPACE_ERROR_CODES: ReadonlySet<string> = new Set<WorkspaceErrorCode>([
  'invalidProjectRoot',
  'invalidPath',
  'notFound',
  'corrupted',
  'unsupportedSchemaVersion',
  'validation',
  'io',
]);

export function createDefaultCamera(): CameraState {
  return { x: 0, y: 0, zoom: 1 };
}

export function isWorkspaceError(value: unknown): value is WorkspaceError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === 'string' &&
    WORKSPACE_ERROR_CODES.has(candidate.code) &&
    typeof candidate.message === 'string'
  );
}
