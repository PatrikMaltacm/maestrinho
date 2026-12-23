export const TERMINAL_FONT_SIZE = 13;
export const TERMINAL_LINE_HEIGHT = 1.2;
export const TERMINAL_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
export const TERMINAL_SCROLLBAR_GUTTER_PX = 14;
export const MIN_TERMINAL_COLS = 20;
export const MIN_TERMINAL_ROWS = 6;

export interface CellSize {
  width: number;
  height: number;
}

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

const cellMeasureCache = new Map<string, CellSize>();

/**
 * Measures monospace cell metrics using an offscreen 2D canvas so the result
 * is completely unaffected by CSS `transform: scale(zoom)` on ancestor layers.
 */
export function measureUnscaledCellSize(
  fontFamily: string = TERMINAL_FONT_FAMILY,
  fontSize: number = TERMINAL_FONT_SIZE,
  lineHeight: number = TERMINAL_LINE_HEIGHT,
): CellSize {
  const safeFontSize = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : TERMINAL_FONT_SIZE;
  const safeLineHeight =
    Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : TERMINAL_LINE_HEIGHT;
  const cacheKey = `${safeFontSize}|${safeLineHeight}|${fontFamily}`;
  const cached = cellMeasureCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  let charWidth = safeFontSize * 0.6;
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.font = `${safeFontSize}px ${fontFamily}`;
        const sample = 'WWWWWWWWWW';
        const measured = ctx.measureText(sample).width / sample.length;
        if (Number.isFinite(measured) && measured > 0) {
          charWidth = measured;
        }
      }
    } catch {
      // Fall back to deterministic ratio when 2D canvas is unavailable (e.g. jsdom).
    }
  }

  const size: CellSize = {
    width: charWidth,
    height: Math.max(1, Math.ceil(safeFontSize * safeLineHeight)),
  };
  cellMeasureCache.set(cacheKey, size);
  return size;
}

function parsePx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Computes terminal cols/rows from unscaled layout dimensions (`clientWidth`/`clientHeight`)
 * and offscreen cell metrics, preventing drift when the canvas is zoomed with CSS `scale()`.
 */
export function computeTerminalDimensions(
  container: HTMLElement,
  options?: {
    fontFamily?: string;
    fontSize?: number;
    lineHeight?: number;
    scrollbarGutterPx?: number;
    minCols?: number;
    minRows?: number;
  },
): TerminalDimensions | null {
  const clientWidth = container.clientWidth;
  const clientHeight = container.clientHeight;
  if (clientWidth <= 0 || clientHeight <= 0) {
    return null;
  }

  let padX = 0;
  let padY = 0;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(container);
    padX = parsePx(style.paddingLeft) + parsePx(style.paddingRight);
    padY = parsePx(style.paddingTop) + parsePx(style.paddingBottom);
  }

  const gutter = options?.scrollbarGutterPx ?? TERMINAL_SCROLLBAR_GUTTER_PX;
  const innerWidth = Math.max(0, clientWidth - padX - gutter);
  const innerHeight = Math.max(0, clientHeight - padY);
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const cell = measureUnscaledCellSize(
    options?.fontFamily ?? TERMINAL_FONT_FAMILY,
    options?.fontSize ?? TERMINAL_FONT_SIZE,
    options?.lineHeight ?? TERMINAL_LINE_HEIGHT,
  );
  const minCols = options?.minCols ?? MIN_TERMINAL_COLS;
  const minRows = options?.minRows ?? MIN_TERMINAL_ROWS;

  return {
    cols: Math.max(minCols, Math.floor(innerWidth / cell.width)),
    rows: Math.max(minRows, Math.floor(innerHeight / cell.height)),
  };
}
