import type { CanvasNode } from '../types/workspace';

export const MAX_NOTE_CONTEXT_CHARS = 8192;

export type MentionCategory = 'terminal' | 'note';

export interface MentionItem {
  node: CanvasNode;
  slug: string;
  category: MentionCategory;
}

export interface ActiveMentionQuery {
  start: number;
  end: number;
  query: string;
}

export function isTerminalNode(node: CanvasNode): boolean {
  return node.kind === 'terminal' || node.kind === 'agent';
}

export function toMentionSlug(title: string, fallbackId: string): string {
  const normalized = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || fallbackId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'node';
}

export function buildMentionItems(nodes: readonly CanvasNode[]): MentionItem[] {
  const used = new Set<string>();
  return nodes.map((node) => {
    const base = toMentionSlug(node.title, node.id);
    let slug = base;
    let suffix = 2;
    while (used.has(slug)) {
      slug = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(slug);
    return {
      node,
      slug,
      category: isTerminalNode(node) ? 'terminal' : 'note',
    };
  });
}

export function findActiveMentionQuery(
  text: string,
  cursorIndex: number,
): ActiveMentionQuery | null {
  const clamped = Math.max(0, Math.min(cursorIndex, text.length));
  const before = text.slice(0, clamped);
  const atIndex = before.lastIndexOf('@');
  if (atIndex === -1) {
    return null;
  }
  if (atIndex > 0 && !/\s/.test(before[atIndex - 1] ?? '')) {
    return null;
  }
  const query = before.slice(atIndex + 1);
  if (/\s/.test(query)) {
    return null;
  }
  return {
    start: atIndex,
    end: clamped,
    query: query.toLowerCase(),
  };
}

export function filterMentionItems(
  items: readonly MentionItem[],
  query: string,
): MentionItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [...items];
  }
  return items.filter(
    (item) =>
      item.slug.includes(normalized) ||
      item.node.title.toLowerCase().includes(normalized),
  );
}

export function applyMentionSelection(
  text: string,
  active: ActiveMentionQuery,
  slug: string,
): { text: string; cursor: number } {
  const prefix = text.slice(0, active.start);
  const suffix = text.slice(active.end);
  const inserted = `@${slug} `;
  return {
    text: `${prefix}${inserted}${suffix}`,
    cursor: prefix.length + inserted.length,
  };
}

export function parseMentionSlugs(text: string): string[] {
  const seen = new Set<string>();
  const matches = text.matchAll(/(?:^|\s)@([a-zA-Z0-9_-]+)/g);
  for (const match of matches) {
    const slug = match[1]?.toLowerCase();
    if (slug) {
      seen.add(slug);
    }
  }
  return [...seen];
}

export function resolveComposerTarget(
  nodes: readonly CanvasNode[],
  mentionedSlugs: readonly string[],
  items: readonly MentionItem[],
  preferredIds: {
    selectedTargetId: string | null;
    liftedNodeId: string | null;
    dockedNodeId: string | null;
    focusedNodeId: string | null;
  },
): CanvasNode | null {
  const terminals = nodes.filter(isTerminalNode);
  if (terminals.length === 0) {
    return null;
  }

  for (const slug of mentionedSlugs) {
    const match = items.find((item) => item.slug === slug && item.category === 'terminal');
    if (match) {
      return match.node;
    }
  }

  const candidates = [
    preferredIds.selectedTargetId,
    preferredIds.liftedNodeId,
    preferredIds.dockedNodeId,
    preferredIds.focusedNodeId,
  ];
  for (const id of candidates) {
    if (!id) {
      continue;
    }
    const found = terminals.find((node) => node.id === id);
    if (found) {
      return found;
    }
  }

  return terminals[0] ?? null;
}

/**
 * Strips ANSI escape sequences, bracketed-paste markers, and C0/C1/DEL control chars,
 * collapsing line breaks into single spaces so sending via PTY never executes unintended lines.
 */
export function sanitizeSingleLineForPty(raw: string): string {
  // Strip CSI/OSC ANSI sequences and bracketed-paste toggles using char-level state scan (lint-safe).
  let cleaned = '';
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x1b) {
      const next = raw[i + 1];
      if (next === '[') {
        i += 2;
        while (i < raw.length) {
          const c = raw.charCodeAt(i);
          i += 1;
          if (c >= 0x40 && c <= 0x7e) {
            break;
          }
        }
        continue;
      }
      if (next === ']') {
        i += 2;
        while (i < raw.length) {
          const c = raw.charCodeAt(i);
          if (c === 0x07) {
            i += 1;
            break;
          }
          if (c === 0x1b && raw[i + 1] === '\\') {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
      i += 1;
      continue;
    }
    if (code === 0x0d || code === 0x0a || code === 0x09) {
      cleaned += ' ';
      i += 1;
      continue;
    }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      i += 1;
      continue;
    }
    cleaned += raw[i];
    i += 1;
  }

  return cleaned.replace(/\s+/g, ' ').trim();
}

export function formatPromptPayloadForPty(
  prompt: string,
  attachedNotes: readonly { slug: string; contentRef: string; content: string }[],
): string {
  const cleanPrompt = sanitizeSingleLineForPty(prompt);
  if (attachedNotes.length === 0) {
    return `${cleanPrompt}\r`;
  }

  const noteSegments = attachedNotes.map((note) => {
    const rawTrimmed = note.content.trim();
    const bounded =
      rawTrimmed.length > MAX_NOTE_CONTEXT_CHARS
        ? `${rawTrimmed.slice(0, MAX_NOTE_CONTEXT_CHARS)} [truncado]`
        : rawTrimmed;
    const flatContent = sanitizeSingleLineForPty(bounded);
    return `[nota @${note.slug} (${note.contentRef}): ${flatContent}]`;
  });

  const combined = sanitizeSingleLineForPty(`${cleanPrompt} ${noteSegments.join(' ')}`);
  return `${combined}\r`;
}
