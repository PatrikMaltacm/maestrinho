import { describe, expect, it, vi } from 'vitest';
import { WEBGL_MIN_ZOOM, WebglPool } from './webglPool';

describe('WebglPool', () => {
  it('respeita orcamento maximo e evicta menor prioridade para no focado', () => {
    const pool = new WebglPool(2, WEBGL_MIN_ZOOM);
    const revokeA = vi.fn();
    const revokeB = vi.fn();
    const revokeC = vi.fn();

    expect(
      pool.acquire('a', { isVisible: true, zoom: 1, priority: 0, onRevoke: revokeA }),
    ).toBe(true);
    expect(
      pool.acquire('b', { isVisible: true, zoom: 1, priority: 0, onRevoke: revokeB }),
    ).toBe(true);
    expect(pool.size).toBe(2);

    // Equal priority does not thrash active holders.
    expect(
      pool.acquire('c', { isVisible: true, zoom: 1, priority: 0, onRevoke: revokeC }),
    ).toBe(false);
    expect(revokeA).not.toHaveBeenCalled();

    // Higher priority (focused/lifted) evicts oldest lowest-priority context.
    expect(
      pool.acquire('c', { isVisible: true, zoom: 1, priority: 2, onRevoke: revokeC }),
    ).toBe(true);
    expect(revokeA).toHaveBeenCalledTimes(1);
    expect(pool.has('a')).toBe(false);
    expect(pool.has('b')).toBe(true);
    expect(pool.has('c')).toBe(true);
  });

  it('libera por zoom baixo, culling e trava apos onContextLoss', () => {
    const pool = new WebglPool(2, 0.55);
    const revoke = vi.fn();

    expect(
      pool.acquire('t1', { isVisible: true, zoom: 1, priority: 0, onRevoke: revoke }),
    ).toBe(true);
    expect(
      pool.acquire('t1', { isVisible: true, zoom: 0.4, priority: 0, onRevoke: revoke }),
    ).toBe(false);
    expect(pool.has('t1')).toBe(false);

    expect(
      pool.acquire('t1', { isVisible: false, zoom: 1, priority: 0, onRevoke: revoke }),
    ).toBe(false);

    expect(
      pool.acquire('t1', { isVisible: true, zoom: 1, priority: 0, onRevoke: revoke }),
    ).toBe(true);
    pool.notifyContextLoss('t1');
    expect(pool.has('t1')).toBe(false);
    expect(
      pool.acquire('t1', { isVisible: true, zoom: 1, priority: 2, onRevoke: revoke }),
    ).toBe(false);
  });
});
