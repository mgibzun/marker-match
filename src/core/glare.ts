/** Видимый блик на краске по одному снимку (ТЗ 6.5). */
import { linearToLab, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { quantile } from './stats.ts';

/** Точка ярче бумаги во столько раз — это уже отсвет, а не цвет. */
const OVER_PAPER = 1.06;
/** Если такая доля зоны ярче бумаги, цвет завышен. */
const OVER_SHARE = 0.18;
/**
 * На бледной краске блик рваный: по бороздкам мазков яркость скачет выше бумаги. Хватает и малой
 * доли таких точек, если размах яркости по зоне (от 5 % до 95 %) больше ROUGH. На реальных карточках
 * у блика на 259 и 319 доля 0,14 и 0,23 при размахе 0,15 и 0,24, у гладкой белой 320 — 0 и 0,06.
 */
const ROUGH_SHARE = 0.06;
const ROUGH = 0.1;
/** Вся зона бледной краски светлая. Если есть и тёмное, зона задела контур или соседнюю краску. */
const PALE_FLOOR = 0.7;
/** Гладкая белая краска бывает белее бумаги: это не блик, пока она почти без оттенка и не ярче этого. */
const WHITE_CHROMA = 8;
const WHITEST_PAINT = 1.15;
/** Направления, вдоль которых ищутся полосы, и число полос. */
const DIRECTIONS = 12;
const BANDS = 6;
/**
 * Какую часть разброса светлоты объясняют полосы вдоль одного направления. У блика пятна лежат как
 * попало: 0,12–0,34. Если зона задела контур, бумагу, соседнюю краску или край тени — обычно от 0,6.
 */
const MAX_BANDED = 0.45;
/** Доля чистой бумаги в зоне, от которой зона считается заехавшей за край краски. */
const MAX_PAPER = 0.1;
const PAPER_MIN = 0.88;
const PAPER_MAX = 1.1;
/** Блик светлее краски: светлый хвост не короче этой доли тёмного. Иначе это пятно темнее краски. */
const MIN_LIGHT_TAIL = 0.5;

/** Яркость точек относительно бумаги. */
function levelsOf(pixels: Float64Array, white: LinearRgb): Float64Array {
  const paper = luminance(...white);
  return Float64Array.from({ length: pixels.length / 3 }, (_, i) => luminance(pixels[3 * i], pixels[3 * i + 1], pixels[3 * i + 2]) / Math.max(paper, 1e-4));
}

const overShare = (levels: Float64Array): number => levels.filter((level) => level > OVER_PAPER).length / Math.max(1, levels.length);

/** Для печати: напечатанный цвет не бывает ярче бумаги, поэтому хватает одной доли. */
export const isPrintGlare = (pixels: Float64Array, white: LinearRgb): boolean => overShare(levelsOf(pixels, white)) > OVER_SHARE;

/** Блик на бледной краске: точки ярче бумаги есть, и это не ровная белая краска. */
function isPaleGlare(pixels: Float64Array, white: LinearRgb, chroma: number): boolean {
  const levels = levelsOf(pixels, white);
  const over = overShare(levels);
  if (over <= ROUGH_SHARE) return false;
  const [low, middle, high] = [0.05, 0.5, 0.95].map((share) => quantile(levels, share));
  if (low < PALE_FLOOR) return false;
  return high - low > ROUGH || (over > OVER_SHARE && (chroma > WHITE_CHROMA || middle > WHITEST_PAINT));
}

/**
 * Виден ли блик на краске: бледная зона местами ярче бумаги или, если зона неровная (uneven),
 * светлые пятна лежат на ней вразброс, а не полосой чужого цвета. chroma — насыщенность цвета зоны, places — место каждого пикселя в зоне, pixels — их
 * линейный RGB тройками.
 *
 * Ровный блик, который высветляет весь образец одинаково, по одному снимку не виден: такой образец
 * не отличить от более светлой краски.
 */
export function isGlare(places: readonly [number, number][], pixels: Float64Array, white: LinearRgb, chroma: number, uneven: boolean): boolean {
  if (places.length < 4 * BANDS) return false;
  if (isPaleGlare(pixels, white, chroma)) return true;
  if (!uneven) return false;
  let paper = 0;
  const lightness = places.map((_, i) => {
    const color = white.map((level, c) => pixels[3 * i + c] / Math.max(level, 1e-4)) as LinearRgb;
    if (Math.min(...color) > PAPER_MIN && Math.max(...color) < PAPER_MAX) paper++;
    return linearToLab(...color)[0];
  });
  const [dark, middle, light] = [0.1, 0.5, 0.9].map((share) => quantile(lightness, share));
  return paper < MAX_PAPER * places.length && light - middle > MIN_LIGHT_TAIL * (middle - dark) && bandedShare(places, lightness) < MAX_BANDED;
}

/** Наибольшая по направлениям доля дисперсии, которую объясняют средние по полосам. */
function bandedShare(places: readonly [number, number][], values: readonly number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const total = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  let best = 0;
  for (let k = 0; k < DIRECTIONS; k++) {
    const [dx, dy] = [Math.cos((Math.PI * k) / DIRECTIONS), Math.sin((Math.PI * k) / DIRECTIONS)];
    const along = places.map(([u, v]) => u * dx + v * dy);
    const [from, to] = [Math.min(...along), Math.max(...along)];
    const sums = new Float64Array(BANDS);
    const counts = new Float64Array(BANDS);
    along.forEach((position, i) => {
      const band = Math.min(BANDS - 1, Math.floor(((position - from) / (to - from)) * BANDS));
      sums[band] += values[i];
      counts[band]++;
    });
    const explained = sums.reduce((sum, value, b) => (counts[b] ? sum + counts[b] * (value / counts[b] - mean) ** 2 : sum), 0);
    best = Math.max(best, explained / Math.max(total, 1e-9));
  }
  return best;
}
