import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  loadWorkspace,
  openWorkspace,
  pickProjectRoot,
  saveWorkspace,
} from './workspaceClient';
import { WORKSPACE_SCHEMA_VERSION, type Workspace } from '../types/workspace';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedOpen = vi.mocked(open);

const sampleWorkspace: Workspace = {
  schemaVersion: WORKSPACE_SCHEMA_VERSION,
  id: 'ws-test',
  name: 'Projeto Teste',
  projectRoot: 'D:\\Projetos\\Projeto Teste',
  activeFloorId: 'floor-ground',
  floors: [
    {
      id: 'floor-ground',
      name: 'Ground Floor',
      kind: 'ground',
      workdir: '.',
      branch: null,
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
    },
  ],
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
};

describe('workspaceClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('abre dialog nativo de pasta e trata cancelamento', async () => {
    mockedOpen.mockResolvedValueOnce('D:\\Projetos\\Projeto Teste');
    await expect(pickProjectRoot()).resolves.toBe(
      'D:\\Projetos\\Projeto Teste',
    );
    expect(mockedOpen).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: 'Selecionar pasta do projeto',
    });

    mockedOpen.mockResolvedValueOnce(null);
    await expect(pickProjectRoot()).resolves.toBeNull();
  });

  it('encaminha workspace_open, workspace_load e workspace_save via invoke', async () => {
    mockedInvoke.mockResolvedValueOnce(sampleWorkspace);
    await expect(openWorkspace(sampleWorkspace.projectRoot)).resolves.toEqual(
      sampleWorkspace,
    );
    expect(mockedInvoke).toHaveBeenLastCalledWith('workspace_open', {
      projectRoot: sampleWorkspace.projectRoot,
      name: null,
    });

    mockedInvoke.mockResolvedValueOnce(sampleWorkspace);
    await expect(
      openWorkspace(sampleWorkspace.projectRoot, 'Nome Custom'),
    ).resolves.toEqual(sampleWorkspace);
    expect(mockedInvoke).toHaveBeenLastCalledWith('workspace_open', {
      projectRoot: sampleWorkspace.projectRoot,
      name: 'Nome Custom',
    });

    mockedInvoke.mockResolvedValueOnce(sampleWorkspace);
    await expect(loadWorkspace(sampleWorkspace.projectRoot)).resolves.toEqual(
      sampleWorkspace,
    );
    expect(mockedInvoke).toHaveBeenLastCalledWith('workspace_load', {
      projectRoot: sampleWorkspace.projectRoot,
    });

    mockedInvoke.mockResolvedValueOnce(undefined);
    await expect(
      saveWorkspace(sampleWorkspace.projectRoot, sampleWorkspace),
    ).resolves.toBeUndefined();
    expect(mockedInvoke).toHaveBeenLastCalledWith('workspace_save', {
      projectRoot: sampleWorkspace.projectRoot,
      workspace: sampleWorkspace,
    });
  });
});
