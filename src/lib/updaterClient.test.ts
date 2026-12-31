import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkForAppUpdate,
  formatBytesMb,
  formatUpdaterError,
  getCurrentAppVersion,
  isTauriRuntime,
  relaunchApp,
} from './updaterClient';
import * as updaterPlugin from '@tauri-apps/plugin-updater';
import * as processPlugin from '@tauri-apps/plugin-process';
import * as appApi from '@tauri-apps/api/app';

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: vi.fn(),
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn(),
}));

const mockedCheck = vi.mocked(updaterPlugin.check);
const mockedRelaunch = vi.mocked(processPlugin.relaunch);
const mockedGetVersion = vi.mocked(appApi.getVersion);

function setTauriRuntime(enabled: boolean) {
  if (enabled) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
    });
  } else {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  }
}

describe('updaterClient', () => {
  afterEach(() => {
    setTauriRuntime(false);
    vi.clearAllMocks();
  });

  it('guards calls outside Tauri runtime', async () => {
    setTauriRuntime(false);
    expect(isTauriRuntime()).toBe(false);
    expect(await getCurrentAppVersion()).toBeNull();
    expect(await checkForAppUpdate()).toBeNull();
    await relaunchApp();

    expect(mockedGetVersion).not.toHaveBeenCalled();
    expect(mockedCheck).not.toHaveBeenCalled();
    expect(mockedRelaunch).not.toHaveBeenCalled();
  });

  it('returns current app version inside Tauri runtime', async () => {
    setTauriRuntime(true);
    mockedGetVersion.mockResolvedValue('0.2.0');

    expect(await getCurrentAppVersion()).toBe('0.2.0');
  });

  it('tracks download progress across Started, Progress and Finished events', async () => {
    setTauriRuntime(true);
    const closeSpy = vi.fn(async () => undefined);
    const downloadAndInstallSpy = vi.fn(
      async (cb?: (event: updaterPlugin.DownloadEvent) => void) => {
        cb?.({ event: 'Started', data: { contentLength: 1000 } });
        cb?.({ event: 'Progress', data: { chunkLength: 250 } });
        cb?.({ event: 'Progress', data: { chunkLength: 500 } });
        cb?.({ event: 'Finished' });
      },
    );

    mockedCheck.mockResolvedValue({
      version: '0.3.0',
      currentVersion: '0.2.0',
      date: '2026-12-31T00:00:00Z',
      body: 'Novidades da versão',
      downloadAndInstall: downloadAndInstallSpy,
      close: closeSpy,
    } as unknown as updaterPlugin.Update);

    const handle = await checkForAppUpdate();
    expect(handle).not.toBeNull();
    expect(handle?.version).toBe('0.3.0');
    expect(handle?.currentVersion).toBe('0.2.0');

    const events: unknown[] = [];
    await handle?.downloadAndInstall((progress) => events.push(progress));

    expect(events).toEqual([
      { phase: 'started', downloadedBytes: 0, contentLength: 1000, percent: 0 },
      { phase: 'progress', downloadedBytes: 250, contentLength: 1000, percent: 25 },
      { phase: 'progress', downloadedBytes: 750, contentLength: 1000, percent: 75 },
      { phase: 'finished', downloadedBytes: 750, contentLength: 1000, percent: 100 },
    ]);

    await handle?.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('calls relaunch inside Tauri runtime', async () => {
    setTauriRuntime(true);
    await relaunchApp();
    expect(mockedRelaunch).toHaveBeenCalledTimes(1);
  });

  it('formats sizes and error messages', () => {
    expect(formatBytesMb(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatUpdaterError(new Error('invalid signature'))).toContain(
      'assinatura',
    );
    expect(formatUpdaterError(new Error('network timeout'))).toContain(
      'conexão',
    );
    expect(formatUpdaterError(new Error('HTTP 404 Not Found'))).toContain(
      'manifesto',
    );
    expect(formatUpdaterError('boom')).toBe('Falha ao atualizar: boom');
  });
});
