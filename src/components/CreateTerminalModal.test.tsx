import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CreateTerminalModal } from './CreateTerminalModal';
import type { ProviderInfo } from '../lib/providersClient';

const sampleProviders: ProviderInfo[] = [
  {
    id: 'agy',
    kind: 'agy',
    label: 'Antigravity CLI',
    installed: true,
    executablePath: 'C:\\bin\\agy.exe',
    supportsLogin: true,
    supportsModelFlag: true,
    status: { state: 'authenticated' },
  },
  {
    id: 'claude',
    kind: 'claudeCode',
    label: 'Claude Code',
    installed: true,
    executablePath: 'C:\\Users\\João Silva\\claude.exe',
    supportsLogin: true,
    supportsModelFlag: true,
    status: { state: 'unauthenticated' },
  },
  {
    id: 'codex',
    kind: 'codex',
    label: 'Codex',
    installed: false,
    executablePath: null,
    supportsLogin: true,
    supportsModelFlag: true,
    status: { state: 'notInstalled' },
  },
  {
    id: 'gemini',
    kind: 'geminiCli',
    label: 'Gemini CLI',
    installed: false,
    executablePath: null,
    supportsLogin: false,
    supportsModelFlag: true,
    status: { state: 'notInstalled' },
  },
  {
    id: 'opencode',
    kind: 'openCode',
    label: 'OpenCode',
    installed: true,
    executablePath: 'C:\\bin\\opencode.exe',
    supportsLogin: false,
    supportsModelFlag: true,
    status: { state: 'notRequired' },
  },
  {
    id: 'shell',
    kind: 'shell',
    label: 'Shell nativo',
    installed: true,
    executablePath: 'pwsh.exe',
    supportsLogin: false,
    supportsModelFlag: false,
    status: { state: 'notRequired' },
  },
];

describe('CreateTerminalModal', () => {
  it('renderiza Quick Start, diretorio com espacos/acentos e atualiza sugestao ao trocar provider sem sobrescrever edicao manual', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    render(
      <CreateTerminalModal
        initialProviderId="agy"
        floorRoot={'C:\\Projetos\\Café & Código\\repo'}
        providers={sampleProviders}
        providersLoading={false}
        existingNodeCount={2}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('terminal-modal-cwd')).toHaveTextContent(
      'C:\\Projetos\\Café & Código\\repo',
    );

    const input = screen.getByTestId(
      'terminal-modal-name-input',
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('agy 3');

    // Trocar provider antes de editar atualiza sugestão
    fireEvent.click(screen.getByTestId('terminal-modal-provider-claude'));
    expect(input.value).toBe('Claude 3');
    expect(screen.getByTestId('terminal-modal-command')).toHaveTextContent(
      'C:\\Users\\João Silva\\claude.exe',
    );

    // Editar manualmente e trocar provider não sobrescreve
    fireEvent.change(input, { target: { value: '  QA Revisor  ' } });
    fireEvent.click(screen.getByTestId('terminal-modal-provider-codex'));
    expect(input.value).toBe('  QA Revisor  ');

    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'codex', kind: 'codex' }),
      'QA Revisor',
      null,
    );
  });

  it('valida nome vazio, caracteres de controle e limite de 80 chars', () => {
    const onSubmit = vi.fn();

    render(
      <CreateTerminalModal
        initialProviderId="shell"
        floorRoot={'D:\\Repo'}
        providers={[]}
        providersLoading={false}
        existingNodeCount={0}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const input = screen.getByTestId('terminal-modal-name-input');
    const submit = screen.getByRole('button', { name: 'Criar' });

    // Vazio / só espaços
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(submit);
    expect(screen.getByTestId('terminal-modal-error')).toHaveTextContent(
      /vazio/i,
    );
    expect(onSubmit).not.toHaveBeenCalled();

    // Caractere de controle (\0)
    fireEvent.change(input, { target: { value: 'Dev\u0000Test' } });
    fireEvent.click(submit);
    expect(screen.getByTestId('terminal-modal-error')).toHaveTextContent(
      /controle/i,
    );
    expect(onSubmit).not.toHaveBeenCalled();

    // > 80 caracteres
    fireEvent.change(input, { target: { value: 'a'.repeat(81) } });
    fireEvent.click(submit);
    expect(screen.getByTestId('terminal-modal-error')).toHaveTextContent(/80/);
    expect(onSubmit).not.toHaveBeenCalled();

    // Exatamente 80 caracteres passa
    fireEvent.change(input, { target: { value: 'a'.repeat(80) } });
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shell' }),
      'a'.repeat(80),
      null,
    );
  });

  it('permite selecionar role opcional e envia roleId no submit', () => {
    const onSubmit = vi.fn();
    render(
      <CreateTerminalModal
        initialProviderId="claude"
        floorRoot={'D:\\Repo'}
        providers={sampleProviders}
        providersLoading={false}
        existingNodeCount={0}
        roles={[
          {
            schemaVersion: 1,
            id: 'qa-reviewer',
            name: 'QA Reviewer',
            description: 'Revisa PRs',
            systemPrompt: '',
            defaultProvider: null,
            defaultModel: null,
            allowedTools: [],
            tags: [],
          },
        ]}
        onCancel={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByTestId('terminal-modal-role-select'), {
      target: { value: 'qa-reviewer' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'claude' }),
      'Claude 1',
      'qa-reviewer',
    );
  });

  it('fecha com Escape (sem propagar) e clique no backdrop, mas nao ao clicar dentro', () => {
    const onCancel = vi.fn();
    const outerKeyDown = vi.fn();
    window.addEventListener('keydown', outerKeyDown);

    try {
      render(
        <CreateTerminalModal
          initialProviderId="agy"
          floorRoot={'D:\\Repo'}
          providers={sampleProviders}
          providersLoading={false}
          existingNodeCount={0}
          onCancel={onCancel}
          onSubmit={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByTestId('create-terminal-modal'));
      expect(onCancel).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('create-terminal-backdrop'));
      expect(onCancel).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onCancel).toHaveBeenCalledTimes(2);
      expect(outerKeyDown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', outerKeyDown);
    }
  });
});
