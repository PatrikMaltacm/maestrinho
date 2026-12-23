import { describe, expect, it } from 'vitest';
import type { CanvasNode } from '../types/workspace';
import {
  applyMentionSelection,
  buildMentionItems,
  filterMentionItems,
  findActiveMentionQuery,
  formatPromptPayloadForPty,
  parseMentionSlugs,
  resolveComposerTarget,
  sanitizeSingleLineForPty,
} from './composerHelpers';

function makeNode(
  id: string,
  title: string,
  kind: CanvasNode['kind'],
  contentRef: string | null = null,
): CanvasNode {
  return {
    id,
    title,
    kind,
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    provider: null,
    contentRef,
    metadata: {},
  };
}

describe('composerHelpers', () => {
  it('builds unique mention slugs stripping accents and spaces', () => {
    const items = buildMentionItems([
      makeNode('t1', 'agy 1', 'agent'),
      makeNode('t2', 'AGY 1', 'terminal'),
      makeNode('n1', 'Plano Café', 'note', '.maestrinho/notes/plano-cafe.md'),
    ]);

    expect(items.map((item) => item.slug)).toEqual(['agy-1', 'agy-1-2', 'plano-cafe']);
    expect(items.map((item) => item.category)).toEqual(['terminal', 'terminal', 'note']);
  });

  it('detects, filters, and applies @mention queries', () => {
    const items = buildMentionItems([
      makeNode('t1', 'Dev Terminal', 'terminal'),
      makeNode('n1', 'Especificação', 'note', '.maestrinho/notes/spec.md'),
    ]);

    const query = findActiveMentionQuery('revise @esp', 11);
    expect(query).toEqual({ start: 7, end: 11, query: 'esp' });
    expect(findActiveMentionQuery('email@dominio.com', 17)).toBeNull();
    expect(filterMentionItems(items, 'esp').map((i) => i.node.id)).toEqual(['n1']);

    const applied = applyMentionSelection('revise @esp', query!, 'especificacao');
    expect(applied.text).toBe('revise @especificacao ');
    expect(applied.cursor).toBe('revise @especificacao '.length);
    expect(parseMentionSlugs(applied.text)).toEqual(['especificacao']);
  });

  it('resolves target preferring explicit @terminal over fallback ids', () => {
    const nodes = [
      makeNode('t1', 'Shell 1', 'terminal'),
      makeNode('t2', 'agy QA', 'agent'),
      makeNode('n1', 'Nota', 'note', '.maestrinho/notes/nota.md'),
    ];
    const items = buildMentionItems(nodes);

    const byMention = resolveComposerTarget(nodes, ['nota', 'agy-qa'], items, {
      selectedTargetId: 't1',
      liftedNodeId: 't1',
      dockedNodeId: null,
      focusedNodeId: null,
    });
    expect(byMention?.id).toBe('t2');

    const byLift = resolveComposerTarget(nodes, ['nota'], items, {
      selectedTargetId: null,
      liftedNodeId: 't2',
      dockedNodeId: 't1',
      focusedNodeId: null,
    });
    expect(byLift?.id).toBe('t2');
  });

  it('sanitizes ANSI escapes, control chars, and line breaks for PTY safety', () => {
    const dirty = 'olá\x1b[201~\r\nrm -rf /\x1b]0;title\x07\x7f\u009b31m!';
    expect(sanitizeSingleLineForPty(dirty)).toBe('olá rm -rf /31m!');

    const payload = formatPromptPayloadForPty('analise @spec\npor favor', [
      {
        slug: 'spec',
        contentRef: '.maestrinho/notes/spec.md',
        content: 'linha 1\r\nlinha 2\n',
      },
    ]);
    expect(payload.endsWith('\r')).toBe(true);
    expect(payload.slice(0, -1)).not.toMatch(/[\r\n]/);
    expect(payload).toContain('[nota @spec (.maestrinho/notes/spec.md): linha 1 linha 2]');
  });
});
