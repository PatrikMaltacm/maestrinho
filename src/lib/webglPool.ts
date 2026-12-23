export const MAX_WEBGL_CONTEXTS = 6;
export const WEBGL_MIN_ZOOM = 0.55;

export interface WebglAcquireOptions {
  isVisible: boolean;
  zoom: number;
  priority: number;
  onRevoke: () => void;
}

interface ActiveContext {
  priority: number;
  touchedAt: number;
  onRevoke: () => void;
}

/**
 * Global WebGL context budget pool preventing WebView2/Chromium (~16 context limit) exhaustion.
 * Higher-priority terminals (focused > lifted/docked > normal visible) can evict lower-priority
 * active contexts; evicted holders must dispose their WebglAddon and fall back to DOM rendering.
 */
export class WebglPool {
  private readonly maxContexts: number;
  private readonly minZoom: number;
  private readonly active = new Map<string, ActiveContext>();
  private readonly contextLost = new Set<string>();
  private tick = 0;

  constructor(
    maxContexts: number = MAX_WEBGL_CONTEXTS,
    minZoom: number = WEBGL_MIN_ZOOM,
  ) {
    this.maxContexts = Math.max(1, maxContexts);
    this.minZoom = minZoom;
  }

  canUseWebgl(zoom: number, isVisible: boolean): boolean {
    return isVisible && Number.isFinite(zoom) && zoom >= this.minZoom;
  }

  has(id: string): boolean {
    return this.active.has(id);
  }

  isContextLost(id: string): boolean {
    return this.contextLost.has(id);
  }

  get size(): number {
    return this.active.size;
  }

  acquire(id: string, options: WebglAcquireOptions): boolean {
    if (this.contextLost.has(id) || !this.canUseWebgl(options.zoom, options.isVisible)) {
      this.release(id);
      return false;
    }

    this.tick += 1;
    const existing = this.active.get(id);
    if (existing) {
      existing.priority = options.priority;
      existing.touchedAt = this.tick;
      existing.onRevoke = options.onRevoke;
      return true;
    }

    if (this.active.size < this.maxContexts) {
      this.active.set(id, {
        priority: options.priority,
        touchedAt: this.tick,
        onRevoke: options.onRevoke,
      });
      return true;
    }

    // Find lowest-priority (oldest touched on tie) holder eligible for eviction.
    let victimId: string | null = null;
    let victim: ActiveContext | null = null;
    for (const [candidateId, candidate] of this.active.entries()) {
      if (
        !victim ||
        candidate.priority < victim.priority ||
        (candidate.priority === victim.priority &&
          candidate.touchedAt < victim.touchedAt)
      ) {
        victimId = candidateId;
        victim = candidate;
      }
    }

    if (!victimId || !victim || options.priority <= victim.priority) {
      return false;
    }

    this.active.delete(victimId);
    victim.onRevoke();

    this.active.set(id, {
      priority: options.priority,
      touchedAt: this.tick,
      onRevoke: options.onRevoke,
    });
    return true;
  }

  /** Removes ownership silently (caller is responsible for disposing its own addon). */
  release(id: string): void {
    this.active.delete(id);
  }

  /** Marks context loss so the terminal stays on DOM rendering instead of thrashing retries. */
  notifyContextLoss(id: string): void {
    this.active.delete(id);
    this.contextLost.add(id);
  }

  clearLost(id: string): void {
    this.contextLost.delete(id);
  }

  clear(): void {
    this.active.clear();
    this.contextLost.clear();
    this.tick = 0;
  }
}

export const webglPool = new WebglPool();
