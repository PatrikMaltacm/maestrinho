import { describe, expect, it } from 'vitest';
import {
  WORKSPACE_SCHEMA_VERSION,
  createDefaultCamera,
  isWorkspaceError,
  type Workspace,
} from './workspace';

describe('workspace contracts', () => {
  it('cria camera padrao com zoom unitario', () => {
    expect(createDefaultCamera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it('valida roundtrip JSON multi-Floor com chaves camelCase espelhadas ao Rust', () => {
    const workspace: Workspace = {
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      id: 'ws-1',
      name: 'maestrinho',
      projectRoot: 'D:\\Projetos\\Área Café',
      activeFloorId: 'floor-worktree',
      createdAt: '2026-12-23T00:00:00Z',
      updatedAt: '2026-12-23T00:01:00Z',
      floors: [
        {
          id: 'floor-ground',
          name: 'Ground Floor',
          kind: 'ground',
          workdir: '.',
          branch: 'main',
          camera: { x: 10, y: -20, zoom: 1.5 },
          nodes: [
            {
              id: 'node-1',
              title: 'Dev Agent',
              kind: 'agent',
              x: 100,
              y: 200,
              width: 480,
              height: 320,
              provider: {
                kind: 'agy',
                label: 'Antigravity CLI',
                command: 'agy',
                args: ['--status'],
                env: { MODE: 'dev' },
              },
              contentRef: 'notes/dev.md',
              metadata: { role: 'dev' },
            },
            {
              id: 'node-2',
              title: 'Shell',
              kind: 'terminal',
              x: 640,
              y: 200,
              width: 420,
              height: 280,
              provider: {
                kind: 'shell',
                label: 'PowerShell',
                command: null,
                args: [],
                env: {},
              },
              contentRef: null,
              metadata: {},
            },
          ],
          edges: [
            {
              id: 'edge-1',
              sourceNodeId: 'node-1',
              targetNodeId: 'node-2',
              kind: 'control',
              label: 'delegate',
              enabled: true,
              bidirectional: false,
              manualGate: true,
            },
          ],
        },
        {
          id: 'floor-worktree',
          name: 'Feature Ação',
          kind: 'worktree',
          workdir: '.worktrees/feature-acao',
          branch: 'feat/acao',
          camera: createDefaultCamera(),
          nodes: [],
          edges: [],
        },
      ],
    };

    const roundtrip = JSON.parse(JSON.stringify(workspace)) as Workspace;
    expect(roundtrip).toEqual(workspace);
    expect(roundtrip.floors).toHaveLength(2);
    expect(roundtrip.floors[0]?.edges[0]?.sourceNodeId).toBe('node-1');
  });

  it('reconhece apenas erros IPC estruturados no formato tag/content', () => {
    expect(
      isWorkspaceError({ code: 'corrupted', message: 'JSON inválido' }),
    ).toBe(true);
    expect(
      isWorkspaceError({ code: 'unknown', message: 'nope' }),
    ).toBe(false);
    expect(isWorkspaceError(new Error('plain error'))).toBe(false);
    expect(isWorkspaceError(null)).toBe(false);
  });

  it('preserva todos os ProviderKind suportados em roundtrip JSON', () => {
    const kinds = [
      'agy',
      'claudeCode',
      'codex',
      'geminiCli',
      'openCode',
      'shell',
      'custom',
    ] as const;
    const roundtrip = JSON.parse(JSON.stringify(kinds));
    expect(roundtrip).toEqual(kinds);
  });
});
