import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MarkdownPreview } from './markdownPreview';
import { sanitizeSafeUrl } from './notesClient';

describe('MarkdownPreview', () => {
  it('permite apenas URLs http/https e bloqueia javascript/data', () => {
    expect(sanitizeSafeUrl('https://maestri.app/docs')).toBe(
      'https://maestri.app/docs',
    );
    expect(sanitizeSafeUrl('http://localhost:1420')).toBe(
      'http://localhost:1420/',
    );
    expect(sanitizeSafeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSafeUrl('data:text/html,<script>x</script>')).toBeNull();
  });

  it('renderiza markdown basico e neutraliza HTML/XSS como texto escapado', () => {
    const md = [
      '# Título Principal',
      '',
      'Texto **forte**, *italico*, `inline()` e [ok](https://example.com).',
      'Link ruim: [evil](javascript:alert(1)) e <script>alert(1)</script>.',
      '',
      '- [x] Concluído',
      '- [ ] Pendente',
      '',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');

    const { container } = render(<MarkdownPreview markdown={md} />);
    expect(screen.getByText('Título Principal')).toBeInTheDocument();
    expect(screen.getByText('forte').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: 'ok' })).toHaveAttribute(
      'href',
      'https://example.com/',
    );
    expect(screen.queryByRole('link', { name: 'evil' })).not.toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByText('const x = 1;')).toBeInTheDocument();
  });
});
