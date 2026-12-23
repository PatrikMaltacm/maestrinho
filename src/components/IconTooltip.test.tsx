import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IconTooltip } from './IconTooltip';

describe('IconTooltip', () => {
  it('renderiza em portal fixed no document.body e oculta em leave, blur e scroll', () => {
    const { container } = render(
      <div data-testid="scroll-box" style={{ overflowY: 'auto' }}>
        <IconTooltip label="Novo terminal agy" side="bottom">
          <button type="button" aria-label="Novo terminal agy">
            +
          </button>
        </IconTooltip>
      </div>,
    );

    const button = screen.getByRole('button', { name: 'Novo terminal agy' });
    const scrollBox = screen.getByTestId('scroll-box');

    expect(screen.queryByText('Novo terminal agy')).toBeNull();

    // Pointer hover mounts tooltip directly inside document.body (outside clipped container).
    fireEvent.pointerEnter(button);
    const tipOnHover = screen.getByText('Novo terminal agy');
    expect(container.contains(tipOnHover)).toBe(false);
    expect(document.body.contains(tipOnHover)).toBe(true);
    expect(tipOnHover.style.position).toBe('fixed');
    expect(tipOnHover).toHaveAttribute('aria-hidden', 'true');
    expect(tipOnHover).not.toHaveAttribute('role', 'tooltip');

    fireEvent.pointerLeave(button);
    expect(screen.queryByText('Novo terminal agy')).toBeNull();

    // Focus shows tooltip; blur hides it.
    fireEvent.focus(button);
    expect(screen.getByText('Novo terminal agy')).toBeInTheDocument();
    fireEvent.blur(button);
    expect(screen.queryByText('Novo terminal agy')).toBeNull();

    // Scroll inside nested container (captured) hides tooltip.
    fireEvent.focus(button);
    expect(screen.getByText('Novo terminal agy')).toBeInTheDocument();
    fireEvent.scroll(scrollBox);
    expect(screen.queryByText('Novo terminal agy')).toBeNull();
  });
});
