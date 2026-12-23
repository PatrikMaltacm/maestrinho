import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { Workspace } from '../types/workspace';

export async function pickProjectRoot(): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Selecionar pasta do projeto',
  });

  if (typeof selected === 'string') {
    return selected;
  }

  return null;
}

export async function openWorkspace(
  projectRoot: string,
  name?: string | null,
): Promise<Workspace> {
  return invoke<Workspace>('workspace_open', {
    projectRoot,
    name: name ?? null,
  });
}

export async function loadWorkspace(projectRoot: string): Promise<Workspace> {
  return invoke<Workspace>('workspace_load', { projectRoot });
}

export async function saveWorkspace(
  projectRoot: string,
  workspace: Workspace,
): Promise<void> {
  return invoke<void>('workspace_save', { projectRoot, workspace });
}
