import { useCallback, useEffect, useRef, useState } from 'react';
import {
  checkForAppUpdate,
  formatUpdaterError,
  getCurrentAppVersion,
  isTauriRuntime,
  relaunchApp,
  type AvailableUpdateHandle,
  type UpdateDownloadProgress,
} from '../lib/updaterClient';
import { flushPendingWorkspaceSave } from '../store/useAppStore';

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

const AUTO_CHECK_DELAY_MS = 1500;
const UP_TO_DATE_RESET_MS = 4000;

export interface UseAppUpdaterResult {
  status: UpdaterStatus;
  currentVersion: string | null;
  availableUpdate: AvailableUpdateHandle | null;
  progress: UpdateDownloadProgress | null;
  error: string | null;
  modalOpen: boolean;
  bannerVisible: boolean;
  checkNow: (options?: { manual?: boolean }) => Promise<void>;
  installUpdate: () => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
  dismissBanner: () => void;
}

export function useAppUpdater(): UseAppUpdaterResult {
  const [status, setStatus] = useState<UpdaterStatus>('idle');
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [availableUpdate, setAvailableUpdate] =
    useState<AvailableUpdateHandle | null>(null);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const checkingRef = useRef(false);
  const installingRef = useRef(false);
  const updateRef = useRef<AvailableUpdateHandle | null>(null);
  const upToDateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearUpToDateTimer = useCallback(() => {
    if (upToDateTimerRef.current !== null) {
      clearTimeout(upToDateTimerRef.current);
      upToDateTimerRef.current = null;
    }
  }, []);

  const replaceUpdateHandle = useCallback((next: AvailableUpdateHandle | null) => {
    const prev = updateRef.current;
    if (prev && prev !== next) {
      void prev.close().catch(() => undefined);
    }
    updateRef.current = next;
    setAvailableUpdate(next);
  }, []);

  const checkNow = useCallback(
    async ({ manual = true }: { manual?: boolean } = {}) => {
      if (checkingRef.current || installingRef.current) {
        return;
      }
      if (!isTauriRuntime()) {
        return;
      }

      clearUpToDateTimer();
      checkingRef.current = true;
      setStatus('checking');
      if (manual) {
        setError(null);
      }

      try {
        const nextUpdate = await checkForAppUpdate();
        if (!mountedRef.current) {
          if (nextUpdate) {
            void nextUpdate.close().catch(() => undefined);
          }
          return;
        }

        if (nextUpdate) {
          setCurrentVersion(nextUpdate.currentVersion);
          replaceUpdateHandle(nextUpdate);
          setProgress(null);
          setError(null);
          setStatus('available');
          if (manual) {
            setDismissedVersion(null);
          }
        } else {
          replaceUpdateHandle(null);
          setProgress(null);
          setError(null);
          if (manual) {
            setStatus('upToDate');
            upToDateTimerRef.current = setTimeout(() => {
              upToDateTimerRef.current = null;
              if (mountedRef.current && !checkingRef.current && !installingRef.current) {
                setStatus('idle');
              }
            }, UP_TO_DATE_RESET_MS);
          } else {
            setStatus('idle');
          }
        }
      } catch (err) {
        if (!mountedRef.current) {
          return;
        }
        if (manual) {
          setError(formatUpdaterError(err));
          setStatus('error');
        } else {
          // Automatic startup check stays silent when offline, in dev, or before first latest.json.
          setError(null);
          setStatus(updateRef.current ? 'available' : 'idle');
        }
      } finally {
        checkingRef.current = false;
      }
    },
    [clearUpToDateTimer, replaceUpdateHandle],
  );

  const installUpdate = useCallback(async () => {
    const target = updateRef.current;
    if (!target || installingRef.current) {
      return;
    }

    clearUpToDateTimer();
    installingRef.current = true;
    setError(null);
    setProgress({
      phase: 'started',
      downloadedBytes: 0,
      contentLength: null,
      percent: 0,
    });
    setStatus('downloading');

    try {
      await flushPendingWorkspaceSave();
      await target.downloadAndInstall((nextProgress) => {
        if (!mountedRef.current) {
          return;
        }
        setProgress(nextProgress);
        if (nextProgress.phase === 'finished') {
          setStatus('installing');
        }
      });

      if (!mountedRef.current) {
        return;
      }
      setStatus('installing');
      await relaunchApp();
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setError(formatUpdaterError(err));
      setStatus('error');
    } finally {
      installingRef.current = false;
    }
  }, [clearUpToDateTimer]);

  const openModal = useCallback(() => {
    if (!updateRef.current) {
      return;
    }
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    if (installingRef.current) {
      return;
    }
    setModalOpen(false);
    setError(null);
    if (updateRef.current) {
      setStatus('available');
    }
  }, []);

  const dismissBanner = useCallback(() => {
    if (updateRef.current) {
      setDismissedVersion(updateRef.current.version);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    void getCurrentAppVersion().then((version) => {
      if (mountedRef.current && version) {
        setCurrentVersion(version);
      }
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    if (isTauriRuntime()) {
      timer = setTimeout(() => {
        void checkNow({ manual: false });
      }, AUTO_CHECK_DELAY_MS);
    }

    return () => {
      mountedRef.current = false;
      if (timer !== null) {
        clearTimeout(timer);
      }
      clearUpToDateTimer();
      const current = updateRef.current;
      if (current) {
        updateRef.current = null;
        void current.close().catch(() => undefined);
      }
    };
  }, [checkNow, clearUpToDateTimer]);

  const bannerVisible =
    availableUpdate !== null &&
    !modalOpen &&
    dismissedVersion !== availableUpdate.version;

  return {
    status,
    currentVersion,
    availableUpdate,
    progress,
    error,
    modalOpen,
    bannerVisible,
    checkNow,
    installUpdate,
    openModal,
    closeModal,
    dismissBanner,
  };
}
