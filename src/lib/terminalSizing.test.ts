import { describe, expect, it } from 'vitest';
import {
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  computeTerminalDimensions,
  measureUnscaledCellSize,
} from './terminalSizing';

describe('terminalSizing', () => {
  it('retorna metricas positivas e estaveis sem depender de transform scale', () => {
    const size = measureUnscaledCellSize();
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  });

  it('retorna null quando container esta colapsado ou oculto', () => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'clientWidth', { value: 0 });
    Object.defineProperty(el, 'clientHeight', { value: 0 });
    expect(computeTerminalDimensions(el)).toBeNull();
  });

  it('calcula cols e rows a partir de clientWidth/clientHeight menos padding e gutter', () => {
    const el = document.createElement('div');
    el.style.paddingLeft = '6px';
    el.style.paddingRight = '6px';
    el.style.paddingTop = '6px';
    el.style.paddingBottom = '6px';
    Object.defineProperty(el, 'clientWidth', { value: 680 });
    Object.defineProperty(el, 'clientHeight', { value: 400 });

    const dims = computeTerminalDimensions(el);
    expect(dims).not.toBeNull();
    expect(dims!.cols).toBeGreaterThan(60);
    expect(dims!.rows).toBeGreaterThan(18);
  });

  it('respeita limites minimos para cards muito pequenos', () => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'clientWidth', { value: 40 });
    Object.defineProperty(el, 'clientHeight', { value: 20 });

    const dims = computeTerminalDimensions(el);
    expect(dims).toEqual({ cols: MIN_TERMINAL_COLS, rows: MIN_TERMINAL_ROWS });
  });
});
