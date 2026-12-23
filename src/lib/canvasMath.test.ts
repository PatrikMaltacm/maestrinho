import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_NODE_HEIGHT,
  MIN_NODE_WIDTH,
  MIN_ZOOM,
  clampNodeSize,
  computeMinimapProjection,
  fitBoundsToViewport,
  getVisibleWorldBounds,
  isNodeVisible,
  minimapPointToWorld,
  screenToWorld,
  worldRectToMinimap,
  worldToScreen,
  zoomAtPoint,
} from './canvasMath';

describe('canvasMath', () => {
  it('converte ida e volta entre coordenadas de tela e mundo', () => {
    const camera = { x: 120, y: -40, zoom: 1.5 };
    const screen = { x: 420, y: 260 };
    const world = screenToWorld(screen, camera);

    expect(world).toEqual({ x: 200, y: 200 });
    expect(worldToScreen(world, camera)).toEqual(screen);
  });

  it('mantem o ponto sob o cursor fixo ao aplicar zoom e aplica clamp', () => {
    const camera = { x: 50, y: 80, zoom: 1 };
    const cursor = { x: 300, y: 200 };
    const before = screenToWorld(cursor, camera);

    const zoomedIn = zoomAtPoint(camera, cursor, 2);
    const after = screenToWorld(cursor, zoomedIn);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(zoomedIn.zoom).toBe(2);

    expect(zoomAtPoint(camera, cursor, 99).zoom).toBe(MAX_ZOOM);
    expect(zoomAtPoint(camera, cursor, 0.01).zoom).toBe(MIN_ZOOM);
  });

  it('calcula bounds visiveis e culling com margem configuravel', () => {
    const bounds = getVisibleWorldBounds(
      { x: -100, y: -50, zoom: 2 },
      { width: 800, height: 600 },
    );
    expect(bounds).toEqual({ x: 50, y: 25, width: 400, height: 300 });

    expect(
      isNodeVisible({ x: 100, y: 100, width: 200, height: 150 }, bounds, 0),
    ).toBe(true);
    expect(
      isNodeVisible({ x: 600, y: 100, width: 200, height: 150 }, bounds, 0),
    ).toBe(false);
    // Just outside viewport, but inside margin of 160px
    expect(
      isNodeVisible({ x: 600, y: 100, width: 200, height: 150 }, bounds, 160),
    ).toBe(true);
  });

  it('limita tamanho minimo dos nos e centraliza fitBoundsToViewport', () => {
    expect(clampNodeSize(50, 20)).toEqual({
      width: MIN_NODE_WIDTH,
      height: MIN_NODE_HEIGHT,
    });
    expect(clampNodeSize(500, 400)).toEqual({ width: 500, height: 400 });

    const fit = fitBoundsToViewport(
      { x: 0, y: 0, width: 1000, height: 500 },
      { width: 1000, height: 800 },
      100,
    );
    expect(fit.zoom).toBeCloseTo(0.8, 5);
    const centerScreen = worldToScreen({ x: 500, y: 250 }, fit);
    expect(centerScreen.x).toBeCloseTo(500, 5);
    expect(centerScreen.y).toBeCloseTo(400, 5);
  });

  it('projeta nos e viewport no minimapa e converte clique de volta para mundo', () => {
    const nodes = [
      { x: -200, y: -100, width: 300, height: 200 },
      { x: 600, y: 400, width: 400, height: 300 },
    ];
    const visible = { x: 0, y: 0, width: 800, height: 600 };
    const projection = computeMinimapProjection(
      nodes,
      visible,
      { width: 180, height: 120 },
      10,
    );

    const mapped = worldRectToMinimap(visible, projection);
    const back = minimapPointToWorld({ x: mapped.x, y: mapped.y }, projection);
    expect(back.x).toBeCloseTo(visible.x, 5);
    expect(back.y).toBeCloseTo(visible.y, 5);
  });
});
