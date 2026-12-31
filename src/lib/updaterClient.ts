import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type DownloadEvent } from '@tauri-apps/plugin-updater';

export interface UpdateDownloadProgress {
  phase: 'started' | 'progress' | 'finished';
  downloadedBytes: number;
  contentLength: number | null;
  percent: number | null;
}

export interface AvailableUpdateHandle {
  version: string;
  currentVersion: string;
  date: string | null;
  body: string | null;
  downloadAndInstall: (
    onProgress?: (progress: UpdateDownloadProgress) => void,
  ) => Promise<void>;
  close: () => Promise<void>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function getCurrentAppVersion(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    return await getVersion();
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(): Promise<AvailableUpdateHandle | null> {
  if (!isTauriRuntime()) {
    return null;
  }

  const update = await check();
  if (!update) {
    return null;
  }

  return {
    version: update.version,
    currentVersion: update.currentVersion,
    date: update.date ?? null,
    body: update.body ?? null,
    downloadAndInstall: async (onProgress) => {
      let downloadedBytes = 0;
      let contentLength: number | null = null;

      await update.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === 'Started') {
          contentLength =
            typeof event.data.contentLength === 'number' &&
            event.data.contentLength > 0
              ? event.data.contentLength
              : null;
          downloadedBytes = 0;
          onProgress?.({
            phase: 'started',
            downloadedBytes,
            contentLength,
            percent: contentLength ? 0 : null,
          });
          return;
        }

        if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          const percent = contentLength
            ? Math.min(
                100,
                Math.round((downloadedBytes / contentLength) * 100),
              )
            : null;
          onProgress?.({
            phase: 'progress',
            downloadedBytes,
            contentLength,
            percent,
          });
          return;
        }

        if (event.event === 'Finished') {
          onProgress?.({
            phase: 'finished',
            downloadedBytes,
            contentLength,
            percent: 100,
          });
        }
      });
    },
    close: async () => {
      await update.close();
    },
  };
}

export async function relaunchApp(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await relaunch();
}

export function formatBytesMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function formatUpdaterError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'erro desconhecido';
  const lowered = raw.toLowerCase();

  if (lowered.includes('signature') || lowered.includes('pubkey')) {
    return 'Não foi possível validar a assinatura da atualização.';
  }
  if (
    lowered.includes('network') ||
    lowered.includes('connect') ||
    lowered.includes('timed out') ||
    lowered.includes('timeout') ||
    lowered.includes('dns')
  ) {
    return 'Sem conexão para verificar atualizações agora.';
  }
  if (lowered.includes('404') || lowered.includes('not found')) {
    return 'Nenhum manifesto de atualização publicado ainda.';
  }
  return `Falha ao atualizar: ${raw}`;
}
