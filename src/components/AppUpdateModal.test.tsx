import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppUpdateModal } from './AppUpdateModal';
import type { AvailableUpdateHandle } from '../lib/updaterClient';

function createUpdate(
  overrides: Partial<AvailableUpdateHandle> = {},
): AvailableUpdateHandle {
  return {
    version: '0.3.0',
    currentVersion: '0.2.0',
    date: '2026-12-31T00:00:00Z',
    body: '- Melhorias no updater\n- Correções gerais',
    downloadAndInstall: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('AppUpdateModal', () => {
  it('renders version transition, release notes and calls onInstall', () => {
    const onInstall = vi.fn();
    const onClose = vi.fn();

    render(
      <AppUpdateModal
        update={createUpdate()}
        status="available"
        progress={null}
        error={null}
        onClose={onClose}
        onInstall={onInstall}
      />,
    );

    expect(screen.getByText('Atualização disponível')).toBeInTheDocument();
    expect(screen.getByText('v0.3.0')).toBeInTheDocument();
    expect(screen.getByText(/Melhorias no updater/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('app-update-install-btn'));
    expect(onInstall).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows progress bar and blocks closing while downloading', () => {
    const onClose = vi.fn();

    render(
      <AppUpdateModal
        update={createUpdate()}
        status="downloading"
        progress={{
          phase: 'progress',
          downloadedBytes: 1024 * 1024,
          contentLength: 2 * 1024 * 1024,
          percent: 50,
        }}
        error={null}
        onClose={onClose}
        onInstall={vi.fn()}
      />,
    );

    expect(screen.getByTestId('app-update-progress')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByTestId('app-update-install-btn')).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows error alert and retry label when failed', () => {
    render(
      <AppUpdateModal
        update={createUpdate()}
        status="error"
        progress={null}
        error="Sem conexão para verificar atualizações agora."
        onClose={vi.fn()}
        onInstall={vi.fn()}
      />,
    );

    expect(screen.getByTestId('app-update-error')).toHaveTextContent(
      'Sem conexão',
    );
    expect(screen.getByTestId('app-update-install-btn')).toHaveTextContent(
      'Tentar novamente',
    );
  });
});
