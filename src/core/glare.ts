/** Видимый блик на краске по одному снимку (ТЗ 6.5). */
import { linearToLab, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { quantile } from './stats.ts';

/**
 * Краска не бывает ярче бумаги. Если ярче её во столько раз стала такая доля зоны, цвет завышен.
 * На реальных карточках у блика на бледной краске 0,23, у самой бледной краски без блика 0,14, у остальных до 0,02.
 */
const OVER_PAPER = 1.06;
const OVER_SHARE = 0.18;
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

/**
 * Виден ли блик: зона местами ярче бумаги или, если она неровная (uneven), светлые пятна лежат на
 * ней вразброс, а не полосой чужого цвета. places — место каждого пикселя в зоне, pixels — их
 * линейный RGB тройками.
 *
 * Ровный блик, который высветляет весь образец одинаково, по одному снимку не виден: такой образец
 * не отличить от более светлой краски.
 */
export function isGlare(places: readonly [number, number][], pixels: Float64Array, white: LinearRgb, uneven: boolean): boolean {
  if (places.length < 4 * BANDS) return false;
  let [paper, over] = [0, 0];
  const lightness = places.map((_, i) => {
    const color = white.map((level, c) => pixels[3 * i + c] / Math.max(level, 1e-4)) as LinearRgb;
    if (Math.min(...color) > PAPER_MIN && Math.max(...color) < PAPER_MAX) paper++;
    if (luminance(...color) > OVER_PAPER) over++;
    return linearToLab(...color)[0];
  });
  if (over > OVER_SHARE * places.length) return true;
  if (!uneven) return false;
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
