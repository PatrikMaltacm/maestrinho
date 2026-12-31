import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SettingsModal, type SettingsUpdaterProps } from './SettingsModal';
import type { AvailableUpdateHandle } from '../lib/updaterClient';

function createUpdate(
  overrides: Partial<AvailableUpdateHandle> = {},
): AvailableUpdateHandle {
  return {
    version: '0.3.0',
    currentVersion: '0.2.0',
    date: '2026-12-31T00:00:00Z',
    body: '- Nova janela de configurações\n- Melhorias gerais',
    downloadAndInstall: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
}

function createUpdater(
  overrides: Partial<SettingsUpdaterProps> = {},
): SettingsUpdaterProps {
  return {
    status: 'idle',
    currentVersion: '0.2.0',
    availableUpdate: null,
    progress: null,
    error: null,
    onCheckNow: vi.fn(),
    onInstallUpdate: vi.fn(),
    ...overrides,
  };
}

describe('SettingsModal', () => {
  it('renders current version, active project info and checks for updates', () => {
    const onCheckNow = vi.fn();
    const onClose = vi.fn();

    render(
      <SettingsModal
        appName="maestrinho"
        activeProject={{ name: 'Café', projectRoot: 'D:\\Projetos\\Café' }}
        updater={createUpdater({ onCheckNow })}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('Configurações')).toBeInTheDocument();
    expect(screen.getAllByText('v0.2.0').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Café · D:\\Projetos\\Café/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-check-updates-btn'));
    expect(onCheckNow).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows upToDate feedback and error alert', () => {
    const { rerender } = render(
      <SettingsModal
        appName="maestrinho"
        activeProject={null}
        updater={createUpdater({ status: 'upToDate' })}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('settings-up-to-date')).toBeInTheDocument();

    rerender(
      <SettingsModal
        appName="maestrinho"
        activeProject={null}
        updater={createUpdater({
          status: 'error',
          error: 'Sem conexão para verificar atualizações agora.',
        })}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('settings-update-error')).toHaveTextContent(
      'Sem conexão',
    );
  });

  it('shows available update details and triggers install', () => {
    const onInstallUpdate = vi.fn();

    render(
      <SettingsModal
        appName="maestrinho"
        activeProject={null}
        updater={createUpdater({
          status: 'available',
          availableUpdate: createUpdate(),
          onInstallUpdate,
        })}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('settings-update-available')).toBeInTheDocument();
    expect(screen.getByText(/Nova janela de configurações/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-install-update-btn'));
    expect(onInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it('shows progress bar and blocks closing while downloading or installing', () => {
    const onClose = vi.fn();

    const { rerender } = render(
      <SettingsModal
        appName="maestrinho"
        activeProject={null}
        updater={createUpdater({
          status: 'downloading',
          availableUpdate: createUpdate(),
          progress: {
            phase: 'progress',
            downloadedBytes: 1024 * 1024,
            contentLength: 2 * 1024 * 1024,
            percent: 50,
          },
        })}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('settings-update-progress')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByTestId('settings-close-btn')).toBeDisabled();
    expect(screen.getByTestId('settings-install-update-btn')).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <SettingsModal
        appName="maestrinho"
        activeProject={null}
        updater={createUpdater({
          status: 'installing',
          availableUpdate: createUpdate(),
          progress: {
            phase: 'finished',
            downloadedBytes: 2 * 1024 * 1024,
            contentLength: 2 * 1024 * 1024,
            percent: 100,
          },
        })}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('settings-install-update-btn')).toHaveTextContent(
      'Instalando...',
    );
    expect(screen.getByTestId('settings-close-btn')).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
