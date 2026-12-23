import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  BUILTIN_PROVIDERS,
  checkProviderStatus,
  getProviderDescriptor,
  getProviderIdForKind,
  isProviderError,
  listProviders,
  resolveProviderLaunch,
  resolveProviderLogin,
  toPtySpawnRequest,
  type ProviderInfo,
  type ProviderLaunchSpec,
} from './providersClient';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);

describe('providersClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reconhece apenas erros estruturados ProviderError', () => {
    expect(isProviderError({ code: 'notInstalled', message: 'agy' })).toBe(true);
    expect(isProviderError({ code: 'unknown', message: 'nope' })).toBe(false);
    expect(isProviderError(null)).toBe(false);
  });

  it('encaminha comandos IPC de providers e converte launch spec para PtySpawnRequest', async () => {
    const infoList: ProviderInfo[] = [
      {
        id: 'agy',
        kind: 'agy',
        label: 'Antigravity CLI',
        installed: true,
        executablePath: 'C:\\Users\\João\\AppData\\Local\\agy\\bin\\agy.exe',
        supportsLogin: true,
        supportsModelFlag: true,
        status: { state: 'authenticated' },
      },
    ];
    mockedInvoke.mockResolvedValueOnce(infoList);
    await expect(listProviders()).resolves.toEqual(infoList);
    expect(mockedInvoke).toHaveBeenLastCalledWith('providers_list');

    mockedInvoke.mockResolvedValueOnce({ state: 'unauthenticated' });
    await expect(checkProviderStatus('agy')).resolves.toEqual({
      state: 'unauthenticated',
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith('provider_check_status', {
      providerId: 'agy',
    });

    const spec: ProviderLaunchSpec = {
      providerId: 'agy',
      command: 'C:\\bin\\agy.exe',
      args: ['--model', 'gemini-2.5-pro'],
      cwd: 'D:\\Projetos\\Área Café',
      env: {},
    };
    mockedInvoke.mockResolvedValueOnce(spec);
    await expect(
      resolveProviderLaunch('agy', spec.cwd, { model: 'gemini-2.5-pro' }),
    ).resolves.toEqual(spec);
    expect(mockedInvoke).toHaveBeenLastCalledWith('provider_resolve_launch', {
      providerId: 'agy',
      floorCwd: spec.cwd,
      options: { model: 'gemini-2.5-pro' },
    });

    expect(toPtySpawnRequest(spec, 'floor-ground', { cols: 100, rows: 30 })).toEqual({
      id: null,
      nodeId: null,
      floorId: 'floor-ground',
      command: spec.command,
      args: ['--model', 'gemini-2.5-pro'],
      cwd: spec.cwd,
      env: {},
      cols: 100,
      rows: 30,
    });

    const loginSpec: ProviderLaunchSpec = {
      providerId: 'agy',
      command: 'C:\\bin\\agy.exe',
      args: ['login'],
      cwd: spec.cwd,
      env: {},
    };
    mockedInvoke.mockResolvedValueOnce(loginSpec);
    await expect(resolveProviderLogin('agy', spec.cwd)).resolves.toEqual(
      loginSpec,
    );
    expect(mockedInvoke).toHaveBeenLastCalledWith('provider_resolve_login', {
      providerId: 'agy',
      floorCwd: spec.cwd,
    });
  });

  it('mapeia todos os ProviderKind para ids e descritores builtin', () => {
    expect(BUILTIN_PROVIDERS.map((p) => p.id)).toEqual([
      'agy',
      'claude',
      'codex',
      'gemini',
      'opencode',
      'shell',
    ]);
    expect(getProviderIdForKind('agy')).toBe('agy');
    expect(getProviderIdForKind('claudeCode')).toBe('claude');
    expect(getProviderIdForKind('codex')).toBe('codex');
    expect(getProviderIdForKind('geminiCli')).toBe('gemini');
    expect(getProviderIdForKind('openCode')).toBe('opencode');
    expect(getProviderIdForKind('shell')).toBe('shell');
    expect(getProviderIdForKind('custom')).toBe('shell');
    expect(getProviderIdForKind(undefined)).toBe('shell');

    expect(getProviderDescriptor('claudeCode')).toMatchObject({
      id: 'claude',
      label: 'Claude Code',
      nodeKind: 'agent',
    });
    expect(getProviderDescriptor('openCode')).toMatchObject({
      id: 'opencode',
      label: 'OpenCode',
      nodeKind: 'agent',
    });
  });
});
