import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  extractFolderBasename,
  listProjects,
  removeProject,
  setActiveProject,
  upsertProject,
  validateProjectName,
  type ProjectRegistry,
} from './projectsClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

const sampleRegistry: ProjectRegistry = {
  schemaVersion: 1,
  activeProjectId: 'proj-1',
  projects: [
    {
      id: 'proj-1',
      name: 'Projeto Café',
      projectRoot: 'D:\\Área Café\\Projeto',
      lastOpenedAt: '2026-12-23T00:00:00Z',
    },
  ],
};

describe('projectsClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('encaminha comandos IPC de projetos via invoke', async () => {
    mockedInvoke.mockResolvedValueOnce(sampleRegistry);
    await expect(listProjects()).resolves.toEqual(sampleRegistry);
    expect(mockedInvoke).toHaveBeenLastCalledWith('projects_list');

    mockedInvoke.mockResolvedValueOnce(sampleRegistry);
    await expect(
      upsertProject('D:\\Área Café\\Projeto', 'Projeto Café'),
    ).resolves.toEqual(sampleRegistry);
    expect(mockedInvoke).toHaveBeenLastCalledWith('projects_upsert', {
      projectRoot: 'D:\\Área Café\\Projeto',
      name: 'Projeto Café',
    });

    mockedInvoke.mockResolvedValueOnce(sampleRegistry);
    await expect(setActiveProject('proj-1')).resolves.toEqual(sampleRegistry);
    expect(mockedInvoke).toHaveBeenLastCalledWith('projects_set_active', {
      projectId: 'proj-1',
    });

    mockedInvoke.mockResolvedValueOnce({
      schemaVersion: 1,
      activeProjectId: null,
      projects: [],
    });
    await expect(removeProject('proj-1')).resolves.toEqual({
      schemaVersion: 1,
      activeProjectId: null,
      projects: [],
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('projects_remove', {
      projectId: 'proj-1',
    });
  });

  it('extrai basename em paths Windows com espaços e acentos', () => {
    expect(extractFolderBasename('D:\\Área de Projetos\\Meu App Café\\')).toBe(
      'Meu App Café',
    );
    expect(extractFolderBasename('/home/user/repo/')).toBe('repo');
    expect(extractFolderBasename('')).toBe('');
  });

  it('valida nomes de projeto', () => {
    expect(validateProjectName('   ')).toMatch(/Informe/i);
    expect(validateProjectName('bad\0name')).toMatch(/controle/i);
    expect(validateProjectName('a'.repeat(121))).toMatch(/120/);
    expect(validateProjectName('Projeto Café')).toBeNull();
  });
});
