import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CanvasNodeCard } from './CanvasNodeCard';
import type { CanvasNode } from '../types/workspace';

const sampleNode: CanvasNode = {
  id: 'n-dev',
  title: 'agy 1',
  kind: 'agent',
  x: 100,
  y: 120,
  width: 480,
  height: 300,
  provider: {
    kind: 'agy',
    label: 'Antigravity CLI',
    command: null,
    args: [],
    env: {},
  },
  contentRef: null,
  metadata: { providerId: 'agy' },
};

function renderCard(
  overrides?: Partial<React.ComponentProps<typeof CanvasNodeCard>>,
) {
  const props: React.ComponentProps<typeof CanvasNodeCard> = {
    node: sampleNode,
    zoom: 1,
    isVisible: true,
    mode: 'canvas',
    onMove: vi.fn(),
    onResize: vi.fn(),
    onRename: vi.fn(() => ({ ok: true })),
    onToggleLift: vi.fn(),
    onToggleDock: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  };
  return { ...render(<CanvasNodeCard {...props} />), props };
}

describe('CanvasNodeCard — renomeação inline', () => {
  it('entra em edicao ao clicar em Renomear sem disparar Lift nem drag e confirma com Enter', () => {
    const { props } = renderCard();

    const btn = screen.getByTestId('canvas-node-rename-btn-n-dev');
    fireEvent.doubleClick(btn);
    expect(props.onToggleLift).not.toHaveBeenCalled();

    fireEvent.click(btn);
    expect(props.onToggleLift).not.toHaveBeenCalled();

    const input = screen.getByTestId(
      'canvas-node-rename-input-n-dev',
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('agy 1');

    // Double-click and pointerDown on input do not trigger Lift or Move
    fireEvent.doubleClick(input);
    fireEvent.pointerDown(input, { button: 0, clientX: 20, clientY: 20 });
    expect(props.onToggleLift).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '  Dev Principal  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(props.onRename).toHaveBeenCalledWith('n-dev', 'Dev Principal');
    expect(
      screen.queryByTestId('canvas-node-rename-input-n-dev'),
    ).not.toBeInTheDocument();
  });

  it('confirma renomeacao valida no blur', () => {
    const { props } = renderCard();

    fireEvent.click(screen.getByTestId('canvas-node-rename-btn-n-dev'));
    const input = screen.getByTestId('canvas-node-rename-input-n-dev');
    fireEvent.change(input, { target: { value: 'QA' } });
    fireEvent.blur(input);

    expect(props.onRename).toHaveBeenCalledWith('n-dev', 'QA');
    expect(
      screen.queryByTestId('canvas-node-rename-input-n-dev'),
    ).not.toBeInTheDocument();
  });

  it('cancela com Escape restaurando titulo original sem propagar nem chamar onRename', () => {
    const { props } = renderCard();
    const outerKeyDown = vi.fn();
    window.addEventListener('keydown', outerKeyDown);

    try {
      fireEvent.click(screen.getByTestId('canvas-node-rename-btn-n-dev'));
      const input = screen.getByTestId('canvas-node-rename-input-n-dev');
      fireEvent.change(input, { target: { value: 'Scrum Master' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(props.onRename).not.toHaveBeenCalled();
      expect(outerKeyDown).not.toHaveBeenCalled();
      expect(
        screen.queryByTestId('canvas-node-rename-input-n-dev'),
      ).not.toBeInTheDocument();
      expect(screen.getByText('agy 1')).toBeInTheDocument();
    } finally {
      window.removeEventListener('keydown', outerKeyDown);
    }
  });

  it('rejeita titulo vazio no Enter com erro discreto e reverte no blur sem alterar titulo anterior', () => {
    const { props } = renderCard();

    fireEvent.click(screen.getByTestId('canvas-node-rename-btn-n-dev'));
    const input = screen.getByTestId('canvas-node-rename-input-n-dev');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(props.onRename).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('canvas-node-rename-error-n-dev'),
    ).toHaveTextContent(/vazio/i);

    fireEvent.blur(input);
    expect(props.onRename).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId('canvas-node-rename-input-n-dev'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('agy 1')).toBeInTheDocument();
  });

  it('exibe erro quando callback onRename retorna falha no Enter', () => {
    const onRename = vi.fn(() => ({
      ok: false,
      error: 'Nome duplicado.',
    }));
    renderCard({ onRename });

    fireEvent.click(screen.getByTestId('canvas-node-rename-btn-n-dev'));
    const input = screen.getByTestId('canvas-node-rename-input-n-dev');
    fireEvent.change(input, { target: { value: 'QA' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).toHaveBeenCalledWith('n-dev', 'QA');
    expect(
      screen.getByTestId('canvas-node-rename-error-n-dev'),
    ).toHaveTextContent('Nome duplicado.');
  });
});
