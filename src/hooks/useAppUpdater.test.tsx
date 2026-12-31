import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAppUpdater } from './useAppUpdater';
import * as updaterClient from '../lib/updaterClient';
import * as store from '../store/useAppStore';

vi.mock('../lib/updaterClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/updaterClient')>(
    '../lib/updaterClient',
  );
  return {
    ...actual,
    isTauriRuntime: vi.fn(),
    getCurrentAppVersion: vi.fn(),
    checkForAppUpdate: vi.fn(),
    relaunchApp: vi.fn(),
  };
});

vi.mock('../store/useAppStore', async () => {
  const actual = await vi.importActual<typeof import('../store/useAppStore')>(
    '../store/useAppStore',
  );
  return {
    ...actual,
    flushPendingWorkspaceSave: vi.fn(async () => undefined),
  };
});

const mockedIsTauri = vi.mocked(updaterClient.isTauriRuntime);
const mockedGetVersion = vi.mocked(updaterClient.getCurrentAppVersion);
const mockedCheck = vi.mocked(updaterClient.checkForAppUpdate);
const mockedRelaunch = vi.mocked(updaterClient.relaunchApp);
const mockedFlush = vi.mocked(store.flushPendingWorkspaceSave);

describe('useAppUpdater', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockedIsTauri.mockReturnValue(true);
    mockedGetVersion.mockResolvedValue('0.2.0');
    mockedRelaunch.mockResolvedValue(undefined);
    mockedFlush.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps startup check failures silent', async () => {
    mockedCheck.mockRejectedValue(new Error('network timeout'));

    const { result } = renderHook(() => useAppUpdater());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });

    expect(mockedCheck).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();
    expect(result.current.availableUpdate).toBeNull();
  });

  it('surfaces upToDate feedback on manual check', async () => {
    mockedCheck.mockResolvedValue(null);

    const { result } = renderHook(() => useAppUpdater());

    await act(async () => {
      await result.current.checkNow({ manual: true });
    });

    expect(result.current.status).toBe('upToDate');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });

    expect(result.current.status).toBe('idle');
  });

  it('flushes workspace save before downloading, installing and relaunching', async () => {
    const order: string[] = [];
    mockedFlush.mockImplementation(async () => {
      order.push('flush');
    });
    mockedRelaunch.mockImplementation(async () => {
      order.push('relaunch');
    });

    const closeSpy = vi.fn(async () => undefined);
    const fakeUpdate: updaterClient.AvailableUpdateHandle = {
      version: '0.3.0',
      currentVersion: '0.2.0',
      date: '2026-12-31T00:00:00Z',
      body: 'Release notes',
      downloadAndInstall: vi.fn(async (onProgress) => {
        order.push('download');
        onProgress?.({
          phase: 'progress',
          downloadedBytes: 500,
          contentLength: 1000,
          percent: 50,
        });
        onProgress?.({
          phase: 'finished',
          downloadedBytes: 1000,
          contentLength: 1000,
          percent: 100,
        });
      }),
      close: closeSpy,
    };

    mockedCheck.mockResolvedValue(fakeUpdate);

    const { result, unmount } = renderHook(() => useAppUpdater());

    await act(async () => {
      await result.current.checkNow({ manual: true });
    });

    expect(result.current.status).toBe('available');
    expect(result.current.bannerVisible).toBe(true);

    act(() => {
      result.current.dismissBanner();
    });
    expect(result.current.bannerVisible).toBe(false);

    await act(async () => {
      await result.current.installUpdate();
    });

    expect(order).toEqual(['flush', 'download', 'relaunch']);
    expect(result.current.status).toBe('installing');

    unmount();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
