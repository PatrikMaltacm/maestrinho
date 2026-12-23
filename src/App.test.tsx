import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from './App';

describe('App', () => {
  it('renderiza o shell inicial do maestrinho', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'maestrinho' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ambiente pronto')).toBeInTheDocument();
  });
});
