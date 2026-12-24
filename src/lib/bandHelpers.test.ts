import { describe, expect, it } from 'vitest';
import {
  BAND_PADDING_BOTTOM,
  BAND_PADDING_TOP,
  BAND_PADDING_X,
  buildBandId,
  clampBandSize,
  computeBandBoundsFromNodes,
  findNodeBandId,
  findNodesInsideBand,
  formatBandMemberSummary,
  getBandColorPreset,
  getBandCustomColorStyles,
  getFloorBands,
  isBandColorPreset,
  isValidBandColor,
  isValidHexColor,
  MAX_BAND_TITLE_LENGTH,
  MIN_BAND_HEIGHT,
  MIN_BAND_WIDTH,
  validateBandTitle,
} from './bandHelpers';
import type { Band, CanvasNode, Floor } from '../types/workspace';

function makeNode(
  id: string,
  kind: CanvasNode['kind'],
  x: number,
  y: number,
  width = 200,
  height = 120,
): CanvasNode {
  return {
    id,
    title: `Node ${id}`,
    kind,
    x,
    y,
    width,
    height,
    provider: null,
    contentRef: null,
    metadata: {},
  };
}

describe('bandHelpers', () => {
  it('normaliza floor.bands ausente para array vazio (retrocompatibilidade)', () => {
    const legacyFloor: Pick<Floor, 'bands'> = {};
    expect(getFloorBands(legacyFloor)).toEqual([]);

    const band: Band = {
      id: 'b-1',
      title: 'Core',
      color: 'emerald',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      collapsed: false,
      nodeIds: ['n-1'],
    };
    expect(getFloorBands({ bands: [band] })).toEqual([band]);
  });

  it('valida cores de preset e hex #RRGGBB rejeitando injecao CSS e formatos invalidos', () => {
    for (const preset of ['zinc', 'emerald', 'sky', 'amber', 'violet', 'rose']) {
      expect(isBandColorPreset(preset)).toBe(true);
      expect(isValidBandColor(preset)).toBe(true);
      expect(getBandCustomColorStyles(preset)).toEqual({});
    }

    expect(isValidHexColor('#34d399')).toBe(true);
    expect(isValidHexColor('#AABBCC')).toBe(true);
    expect(isValidBandColor('#34d399')).toBe(true);
    expect(getBandCustomColorStyles('#34d399')).toEqual({
      containerBorderColor: '#34d39966',
      containerBgColor: '#34d39914',
      headerBgColor: '#34d39926',
      dotBgColor: '#34d399',
    });

    for (const bad of ['', 'purple', '#fff', '#GGGGGG', 'red;background:url(x)', 'zinc\0']) {
      expect(isValidBandColor(bad)).toBe(false);
      expect(getBandCustomColorStyles(bad)).toEqual({});
    }

    expect(getBandColorPreset('unknown').id).toBe('zinc');
  });

  it('valida titulo do Band (vazio, controle, tamanho maximo, espacos)', () => {
    expect(validateBandTitle('  Squad Alpha  ')).toEqual({
      ok: true,
      title: 'Squad Alpha',
    });
    expect(validateBandTitle('   ').ok).toBe(false);
    expect(validateBandTitle('Band\nQuebra').ok).toBe(false);
    expect(validateBandTitle('Band\0Nulo').ok).toBe(false);
    expect(validateBandTitle('a'.repeat(MAX_BAND_TITLE_LENGTH)).ok).toBe(true);
    expect(validateBandTitle('a'.repeat(MAX_BAND_TITLE_LENGTH + 1)).ok).toBe(false);
  });

  it('aplica clamp no tamanho minimo do Band e lida com NaN/Infinity', () => {
    expect(clampBandSize(50, 40)).toEqual({
      width: MIN_BAND_WIDTH,
      height: MIN_BAND_HEIGHT,
    });
    expect(clampBandSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      width: MIN_BAND_WIDTH,
      height: MIN_BAND_HEIGHT,
    });
    expect(clampBandSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it('gera IDs unicos evitando colisoes', () => {
    expect(buildBandId([], 1000)).toBe('band-1000-1');
    expect(buildBandId(['band-1000-2'], 1000)).toBe('band-1000-3');
  });

  it('identifica nos cujo centro esta dentro do Band e respeita exclusoes', () => {
    const inside = makeNode('n1', 'agent', 100, 100, 100, 100); // center 150,150
    const outside = makeNode('n2', 'agent', 500, 500, 100, 100); // center 550,550
    const excluded = makeNode('n3', 'note', 120, 120, 80, 80); // center 160,160

    const found = findNodesInsideBand(
      { x: 0, y: 0, width: 300, height: 300 },
      [inside, outside, excluded],
      new Set(['n3']),
    );
    expect(found.map((n) => n.id)).toEqual(['n1']);
  });

  it('encontra o Band dono de um no', () => {
    const floor: Pick<Floor, 'bands'> = {
      bands: [
        {
          id: 'b-a',
          title: 'A',
          color: 'zinc',
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          collapsed: false,
          nodeIds: ['n-1'],
        },
      ],
    };
    expect(findNodeBandId(floor, 'n-1')).toBe('b-a');
    expect(findNodeBandId(floor, 'n-2')).toBeNull();
    expect(findNodeBandId({}, 'n-1')).toBeNull();
  });

  it('calcula bounding box com padding e tamanho minimo', () => {
    expect(computeBandBoundsFromNodes([])).toBeNull();

    const n1 = makeNode('n1', 'agent', 100, 200, 300, 200);
    const n2 = makeNode('n2', 'note', 450, 150, 200, 100);
    expect(computeBandBoundsFromNodes([n1, n2])).toEqual({
      x: 100 - BAND_PADDING_X,
      y: 150 - BAND_PADDING_TOP,
      width: 650 - 100 + BAND_PADDING_X * 2,
      height: 400 - 150 + BAND_PADDING_TOP + BAND_PADDING_BOTTOM,
    });

    const tiny = makeNode('t1', 'note', 10, 20, 40, 20);
    const bounds = computeBandBoundsFromNodes([tiny]);
    expect(bounds?.width).toBe(MIN_BAND_WIDTH);
    expect(bounds?.height).toBe(MIN_BAND_HEIGHT);
  });

  it('formata resumo de membros em pt-BR', () => {
    expect(formatBandMemberSummary([])).toBe('Vazio');
    expect(
      formatBandMemberSummary([
        makeNode('a1', 'agent', 0, 0),
        makeNode('a2', 'agent', 0, 0),
        makeNode('n1', 'note', 0, 0),
      ]),
    ).toBe('2 agentes · 1 nota');
    expect(
      formatBandMemberSummary([
        makeNode('a1', 'agent', 0, 0),
        makeNode('t1', 'terminal', 0, 0),
        makeNode('t2', 'terminal', 0, 0),
        makeNode('n1', 'note', 0, 0),
        makeNode('n2', 'note', 0, 0),
      ]),
    ).toBe('1 agente · 2 terminais · 2 notas');
  });
});
