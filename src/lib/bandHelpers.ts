import type { Rect } from './canvasMath';
import type { Band, BandColor, CanvasNode, Floor } from '../types/workspace';

export const MAX_BAND_TITLE_LENGTH = 80;
export const MIN_BAND_WIDTH = 220;
export const MIN_BAND_HEIGHT = 140;
export const DEFAULT_BAND_WIDTH = 760;
export const DEFAULT_BAND_HEIGHT = 520;
export const BAND_PADDING_X = 32;
export const BAND_PADDING_TOP = 56;
export const BAND_PADDING_BOTTOM = 32;

export interface BandColorPreset {
  id: BandColor;
  label: string;
  accentHex: string;
  swatchClass: string;
  containerClass: string;
  headerClass: string;
  collapsedClass: string;
  badgeClass: string;
  dotClass: string;
  resizeClass: string;
}

export const BAND_COLOR_PRESETS: readonly BandColorPreset[] = [
  {
    id: 'zinc',
    label: 'Cinza',
    accentHex: '#a1a1aa',
    swatchClass: 'bg-zinc-400',
    containerClass: 'border-zinc-600/60 bg-zinc-900/30',
    headerClass: 'border-zinc-700/60 bg-zinc-900/90 text-zinc-100',
    collapsedClass: 'border-zinc-600/70 bg-zinc-900/95 text-zinc-100',
    badgeClass: 'bg-zinc-800/90 text-zinc-300 border-zinc-700/70',
    dotClass: 'bg-zinc-400',
    resizeClass: 'border-zinc-500',
  },
  {
    id: 'emerald',
    label: 'Esmeralda',
    accentHex: '#34d399',
    swatchClass: 'bg-emerald-400',
    containerClass: 'border-emerald-500/40 bg-emerald-950/15',
    headerClass: 'border-emerald-500/30 bg-emerald-950/65 text-emerald-100',
    collapsedClass: 'border-emerald-500/45 bg-zinc-900/95 text-emerald-100',
    badgeClass: 'bg-emerald-950/80 text-emerald-300 border-emerald-500/30',
    dotClass: 'bg-emerald-400',
    resizeClass: 'border-emerald-400/70',
  },
  {
    id: 'sky',
    label: 'Azul',
    accentHex: '#38bdf8',
    swatchClass: 'bg-sky-400',
    containerClass: 'border-sky-500/40 bg-sky-950/15',
    headerClass: 'border-sky-500/30 bg-sky-950/65 text-sky-100',
    collapsedClass: 'border-sky-500/45 bg-zinc-900/95 text-sky-100',
    badgeClass: 'bg-sky-950/80 text-sky-300 border-sky-500/30',
    dotClass: 'bg-sky-400',
    resizeClass: 'border-sky-400/70',
  },
  {
    id: 'amber',
    label: 'Âmbar',
    accentHex: '#fbbf24',
    swatchClass: 'bg-amber-400',
    containerClass: 'border-amber-500/40 bg-amber-950/15',
    headerClass: 'border-amber-500/30 bg-amber-950/65 text-amber-100',
    collapsedClass: 'border-amber-500/45 bg-zinc-900/95 text-amber-100',
    badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-500/30',
    dotClass: 'bg-amber-400',
    resizeClass: 'border-amber-400/70',
  },
  {
    id: 'violet',
    label: 'Violeta',
    accentHex: '#a78bfa',
    swatchClass: 'bg-violet-400',
    containerClass: 'border-violet-500/40 bg-violet-950/15',
    headerClass: 'border-violet-500/30 bg-violet-950/65 text-violet-100',
    collapsedClass: 'border-violet-500/45 bg-zinc-900/95 text-violet-100',
    badgeClass: 'bg-violet-950/80 text-violet-300 border-violet-500/30',
    dotClass: 'bg-violet-400',
    resizeClass: 'border-violet-400/70',
  },
  {
    id: 'rose',
    label: 'Rosa',
    accentHex: '#fb7185',
    swatchClass: 'bg-rose-400',
    containerClass: 'border-rose-500/40 bg-rose-950/15',
    headerClass: 'border-rose-500/30 bg-rose-950/65 text-rose-100',
    collapsedClass: 'border-rose-500/45 bg-zinc-900/95 text-rose-100',
    badgeClass: 'bg-rose-950/80 text-rose-300 border-rose-500/30',
    dotClass: 'bg-rose-400',
    resizeClass: 'border-rose-400/70',
  },
];

const PRESET_BY_ID = new Map<string, BandColorPreset>(
  BAND_COLOR_PRESETS.map((preset) => [preset.id, preset]),
);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type BandTitleValidationResult =
  | { ok: true; title: string }
  | { ok: false; error: string };

export function getFloorBands(floor: Pick<Floor, 'bands'>): Band[] {
  return floor.bands ?? [];
}

export function isBandColorPreset(color: string): color is BandColor {
  return PRESET_BY_ID.has(color);
}

export function isValidHexColor(color: string): boolean {
  return HEX_COLOR_RE.test(color);
}

export function isValidBandColor(color: string): boolean {
  return isBandColorPreset(color) || isValidHexColor(color);
}

export function getBandColorPreset(color: string): BandColorPreset {
  return PRESET_BY_ID.get(color) ?? BAND_COLOR_PRESETS[0]!;
}

/**
 * Returns safe inline accent styles only when `color` is a validated `#RRGGBB` hex string.
 */
export function getBandCustomColorStyles(color: string): {
  containerBorderColor?: string;
  containerBgColor?: string;
  headerBgColor?: string;
  dotBgColor?: string;
} {
  if (isBandColorPreset(color) || !isValidHexColor(color)) {
    return {};
  }
  return {
    containerBorderColor: `${color}66`,
    containerBgColor: `${color}14`,
    headerBgColor: `${color}26`,
    dotBgColor: color,
  };
}

export function validateBandTitle(raw: string): BandTitleValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'O nome do Band não pode ficar vazio.' };
  }

  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return {
        ok: false,
        error: 'O nome do Band contém caracteres de controle inválidos.',
      };
    }
  }

  if (trimmed.length > MAX_BAND_TITLE_LENGTH) {
    return {
      ok: false,
      error: `O nome do Band deve ter no máximo ${MAX_BAND_TITLE_LENGTH} caracteres.`,
    };
  }

  return { ok: true, title: trimmed };
}

export function clampBandSize(
  width: number,
  height: number,
): { width: number; height: number } {
  return {
    width: Math.max(
      MIN_BAND_WIDTH,
      Number.isFinite(width) ? width : MIN_BAND_WIDTH,
    ),
    height: Math.max(
      MIN_BAND_HEIGHT,
      Number.isFinite(height) ? height : MIN_BAND_HEIGHT,
    ),
  };
}

export function buildBandId(
  existingIds: readonly string[] = [],
  now: number = Date.now(),
): string {
  const taken = new Set(existingIds);
  let seq = existingIds.length + 1;
  let candidate = `band-${now}-${seq}`;
  while (taken.has(candidate)) {
    seq += 1;
    candidate = `band-${now}-${seq}`;
  }
  return candidate;
}

export function findNodesInsideBand(
  band: Rect,
  nodes: readonly CanvasNode[],
  excludedNodeIds?: ReadonlySet<string>,
): CanvasNode[] {
  const minX = band.x;
  const minY = band.y;
  const maxX = band.x + band.width;
  const maxY = band.y + band.height;

  return nodes.filter((node) => {
    if (excludedNodeIds?.has(node.id)) {
      return false;
    }
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
  });
}

export function findNodeBandId(
  floor: Pick<Floor, 'bands'>,
  nodeId: string,
): string | null {
  for (const band of getFloorBands(floor)) {
    if (band.nodeIds.includes(nodeId)) {
      return band.id;
    }
  }
  return null;
}

export interface BandBoundsPadding {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const DEFAULT_BAND_PADDING: BandBoundsPadding = {
  left: BAND_PADDING_X,
  right: BAND_PADDING_X,
  top: BAND_PADDING_TOP,
  bottom: BAND_PADDING_BOTTOM,
};

export function computeBandBoundsFromNodes(
  nodes: readonly Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>[],
  padding: Partial<BandBoundsPadding> = {},
): Rect | null {
  const first = nodes[0];
  if (!first) {
    return null;
  }

  let minX = first.x;
  let minY = first.y;
  let maxX = first.x + first.width;
  let maxY = first.y + first.height;

  for (let i = 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) {
      continue;
    }
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }

  const padLeft = Math.max(0, padding.left ?? DEFAULT_BAND_PADDING.left);
  const padRight = Math.max(0, padding.right ?? DEFAULT_BAND_PADDING.right);
  const padTop = Math.max(0, padding.top ?? DEFAULT_BAND_PADDING.top);
  const padBottom = Math.max(0, padding.bottom ?? DEFAULT_BAND_PADDING.bottom);

  const rawWidth = maxX - minX + padLeft + padRight;
  const rawHeight = maxY - minY + padTop + padBottom;
  const clamped = clampBandSize(rawWidth, rawHeight);

  return {
    x: Math.round(minX - padLeft),
    y: Math.round(minY - padTop),
    width: Math.round(clamped.width),
    height: Math.round(clamped.height),
  };
}

export function formatBandMemberSummary(nodes: readonly CanvasNode[]): string {
  if (nodes.length === 0) {
    return 'Vazio';
  }

  let agents = 0;
  let terminals = 0;
  let notes = 0;

  for (const node of nodes) {
    if (node.kind === 'agent') {
      agents += 1;
    } else if (node.kind === 'note') {
      notes += 1;
    } else {
      terminals += 1;
    }
  }

  const parts: string[] = [];
  if (agents > 0) {
    parts.push(`${agents} ${agents === 1 ? 'agente' : 'agentes'}`);
  }
  if (terminals > 0) {
    parts.push(`${terminals} ${terminals === 1 ? 'terminal' : 'terminais'}`);
  }
  if (notes > 0) {
    parts.push(`${notes} ${notes === 1 ? 'nota' : 'notas'}`);
  }

  return parts.join(' · ');
}
