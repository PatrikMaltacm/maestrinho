import type { ReactNode } from 'react';
import { sanitizeSafeUrl } from './notesClient';

const INLINE_TOKEN_RE =
  /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_TOKEN_RE.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIndex}`;
    tokenIndex += 1;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-zinc-800/90 px-1 py-0.5 font-mono text-[11px] text-amber-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1] ?? '';
        const href = sanitizeSafeUrl(linkMatch[2] ?? '');
        if (href) {
          nodes.push(
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="text-emerald-300 underline decoration-emerald-500/50 underline-offset-2 hover:text-emerald-200"
            >
              {label}
            </a>,
          );
        } else {
          // Reject javascript:, data:, etc. and render escaped plain text.
          nodes.push(label);
        }
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
    match = INLINE_TOKEN_RE.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Pure React Markdown renderer with zero dangerouslySetInnerHTML usage.
 * Raw HTML (e.g. <script>) is rendered as escaped text; only http/https links are clickable.
 */
export function MarkdownPreview({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={`code-${i}`}
          className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-200"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = (headingMatch[1] ?? '#').length;
      const text = headingMatch[2] ?? '';
      const headingClass =
        level === 1
          ? 'text-base font-semibold text-zinc-50'
          : level === 2
            ? 'text-sm font-semibold text-zinc-100'
            : 'text-xs font-semibold text-zinc-200';
      blocks.push(
        <div key={`h-${i}`} className={headingClass}>
          {renderInline(text, `h-${i}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`q-${i}`}
          className="border-l-2 border-amber-500/50 pl-3 text-xs italic text-zinc-300"
        >
          {renderInline(quoteLines.join(' '), `q-${i}`)}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i] ?? '')) {
        const rawItem = (lines[i] ?? '').replace(/^[-*]\s+/, '');
        const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(rawItem);
        if (taskMatch) {
          const checked = (taskMatch[1] ?? ' ').toLowerCase() === 'x';
          items.push(
            <li key={`li-${i}`} className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={checked}
                readOnly
                tabIndex={-1}
                className="mt-0.5 h-3.5 w-3.5 accent-emerald-500"
              />
              <span className={checked ? 'text-zinc-500 line-through' : ''}>
                {renderInline(taskMatch[2] ?? '', `task-${i}`)}
              </span>
            </li>,
          );
        } else {
          items.push(
            <li key={`li-${i}`} className="ml-4 list-disc">
              {renderInline(rawItem, `li-${i}`)}
            </li>,
          );
        }
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="space-y-1 text-xs text-zinc-200">
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i] ?? '')) {
        const rawItem = (lines[i] ?? '').replace(/^\d+\.\s+/, '');
        items.push(
          <li key={`oli-${i}`} className="ml-4 list-decimal">
            {renderInline(rawItem, `oli-${i}`)}
          </li>,
        );
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="space-y-1 text-xs text-zinc-200">
          {items}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() &&
      !/^(#{1,6}\s+|```|>\s?|[-*]\s+|\d+\.\s+)/.test(lines[i] ?? '')
    ) {
      paraLines.push(lines[i] ?? '');
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="text-xs leading-relaxed text-zinc-200">
        {renderInline(paraLines.join(' '), `p-${i}`)}
      </p>,
    );
  }

  if (blocks.length === 0) {
    return <p className="text-xs italic text-zinc-500">Nota vazia.</p>;
  }

  return <div className="space-y-2">{blocks}</div>;
}
