/** Легенда страницы: поиск полоски внутри примерной рамки, деление на квадраты, измерение (ТЗ 6.2–6.4). */
import { linearToLab, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { distance, inside, midpoint, quadHomography, rectQuad, sampleLinear, subQuad } from './geometry.ts';
import { isPrintGlare } from './glare.ts';
import {
  backgroundPixels,
  buildMeasurement,
  medianLab,
  paperColor,
  sampleZone,
  zoneLabs,
} from './measure.ts';
import { clamp, median, robustCurve, sortedQuantile } from './stats.ts';
import type { Lab, LegendDetection, LegendSquare, LegendStrip, Point, Quad, RasterImage } from './types.ts';

/** Зона измерения — центральная доля квадрата. */
export const SQUARE_ZONE = 0.6;

/* Все размеры ниже — в долях высоты полоски H, если не сказано иное. */

/** Отсчётов выпрямленной полоски на высоту H. */
const UNIT = 40;
/** Поле сверху и снизу выпрямленной полоски. */
const SIDE = 0.6;
/** Насколько полоска может выходить за рамку вдоль своей оси. */
const END_REACH = 1.2;
/** Полосы бумаги по бокам. Ближе нельзя: там размытый край и ореол резкости камеры. */
const PAPER_NEAR = 0.16;
const PAPER_FAR = 0.45;
/** Наименьшая средняя оценка полосы, при которой она считается найденной. */
const MIN_BAND_SCORE = 0.12;
/** Порог «это не бумага» по ΔE76: подстраивается под шум бумаги в этих пределах. */
const ON_MIN = 4;
const ON_MAX = 9;
/** Во сколько раз столбец полоски должен отличаться от бумаги сильнее, чем поля рядом с ним. */
const SIDE_CONTRAST = 2;
/** Допустимый шаг квадратов: от сильно сжатых перспективой до вытянутых прямоугольников. */
const PITCH_MIN = 0.65;
const PITCH_MAX = 1.7;
/** Граница видна, если её оценка не меньше этой. */
const BOUNDARY_VISIBLE = 0.4;
/** Условия уверенного деления. */
const MIN_VISIBLE_SHARE = 0.9;
const WIDTH_TOLERANCE = 0.25;
/** Средняя оценка границ, если число квадратов не подтверждено: у легенд от 0,75, у пальцев и рисунка до 0,5. */
const MIN_SCORE = 0.6;
/** Полоска обязана занимать большую часть рамки, иначе найден посторонний предмет. */
const MIN_FRAME_SHARE = 0.6;
/** Зазоры в легенде тонкие: квадрат занимает не меньше этой доли шага. У складок ткани — около половины. */
const MIN_FILL = 0.65;
/** Доля длины с ровными краями. У напечатанных легенд она выше 0,9, у закрашенного рисунка редко доходит до 0,6. */
const MIN_STRAIGHT = 0.8;
/** Один-два «квадрата» легко находятся случайно: без подтверждения через count им нельзя верить. */
const MIN_CONFIDENT_COUNT = 3;

/** Система рамки: s вдоль полоски от начала, t поперёк от оси рамки. Единица — пиксель фото. */
interface Frame {
  origin: Point;
  es: Point;
  et: Point;
  length: number;
  height: number;
}

/** Выпрямленная полоска: кривые верхнего и нижнего края, перекос границ квадратов. */
interface Band {
  frame: Frame;
  height: number;
  top: (s: number) => number;
  bottom: (s: number) => number;
  /** Наклон границ между квадратами: сдвиг по s на единицу t. Из-за перспективы меняется вдоль s. */
  shear: (s: number) => number;
  /** Доля закрашенной длины, на которой оба края видны и лежат на своих кривых. */
  straight: number;
}

/** Признаки столбцов выпрямленной полоски, шаг H / UNIT. */
interface Columns {
  start: number;
  step: number;
  count: number;
  /** Отличие от бумаги по строкам вне значка: по нему ищутся края квадратов. */
  clean: Float64Array;
  /** Оценка границы 0..1. */
  evidence: Float64Array;
  /**
   * Столбец принадлежит полоске: внутри он заметно отличается от бумаги, а поля рядом с ним — нет.
   * Тень у сгиба листа темнит и поля, поэтому квадратом не считается.
   */
  on: Uint8Array;
  /** Порог «не бумага». */
  threshold: number;
  /** Бумага над столбцом и под ним. */
  whites: PaperSides[];
}

interface Split {
  /** Границы ячеек в столбцах, на одну больше, чем квадратов. */
  bounds: number[];
  score: number;
  /** Доля границ, которые видны на фото. */
  visible: number;
  /** Ширины ячеек не отходят от ожидаемого шага больше чем на WIDTH_TOLERANCE. */
  even: boolean;
  /** Края квадратов в столбцах, если они стоят раздельно. Иначе края ищутся внутри ячеек. */
  edges?: [number, number][];
}

interface Found {
  band: Band;
  columns: Columns;
  extent: [number, number];
  split: Split | null;
  confident: boolean;
}

/**
 * Во сколько раз увеличивать высоту рамки, если с исходной уверенного деления нет: при ошибке углов
 * внутрь на половину высоты полоски от рамки остаётся почти линия.
 */
const FRAME_SCALES = [1, 2.2, 5];

export function detectLegend(image: RasterImage, strip: LegendStrip): LegendDetection {
  const count = strip.count !== undefined && strip.count >= 1 ? Math.round(strip.count) : undefined;
  const frame = makeFrame(strip.quad);
  const found = frame && locate(image, frame, count);
  if (!found) return splitFrame(image, strip.quad, count);

  const { band, columns, extent } = found;
  let { split, confident } = found;
  // Полоска есть, но деление внутри неё не нашлось — тоже 0: число квадратов ниже лишь прикинуто.
  const detectedCount = split ? split.bounds.length - 1 : 0;
  if (count !== undefined && split && detectedCount !== count) {
    split = extendToCount(columns, split, count);
    confident = false;
  }
  if (!split) {
    // Деление не нашлось: полоска делится поровну на count или на число квадратов по высоте.
    const n = count ?? Math.max(1, Math.round((extent[1] - extent[0]) / UNIT));
    split = guessedSplit(evenBounds(extent, n));
    confident = n === 1 && count === 1;
  }
  return { squares: measureSquares(image, band, columns, split), confident, detectedCount };
}

/** Первое уверенное деление с ожидаемым числом квадратов, иначе лучшее из найденных. */
function locate(image: RasterImage, frame: Frame, count: number | undefined): Found | null {
  let best: Found | null = null;
  let bestRank = -Infinity;
  for (const scale of FRAME_SCALES) {
    const height = frame.height * scale;
    if (scale > 1 && height > 0.5 * frame.length) break;
    const band = findBand(image, { ...frame, height });
    if (!band) continue;
    const columns = describeColumns(image, band);
    const apart = separateSquares(columns, band);
    const extent = apart ? ends(apart) : findExtent(columns, band);
    if (!extent) continue;
    const split = apart ?? segment(columns, extent);
    const squares = split ? split.bounds.length - 1 : 0;
    const confident =
      split !== null &&
      split.visible >= MIN_VISIBLE_SHARE &&
      split.score >= (squares === count ? BOUNDARY_VISIBLE : MIN_SCORE) &&
      split.even &&
      band.straight >= MIN_STRAIGHT &&
      (extent[1] - extent[0]) * columns.step >= MIN_FRAME_SHARE * frame.length &&
      (squares >= MIN_CONFIDENT_COUNT || squares === count) &&
      (apart !== null || (fillShare(columns, split.bounds) >= MIN_FILL && !hasPaperCells(columns, split.bounds)));
    const found = { band, columns, extent, split, confident };
    if (confident && (count === undefined || squares === count)) return found;
    const rank = (confident ? 4 : 0) + (squares === count ? 2 : 0) + (split ? split.score * split.visible : -1);
    if (rank > bestRank) [best, bestRank] = [found, rank];
  }
  return best;
}

/* ---------- Рамка и поиск полосы ---------- */

/**
 * Берутся только ось рамки и её средняя высота. Короткие стороны рамки не используются:
 * при ошибке углов они могут быть наклонены вплоть до 45°.
 */
function makeFrame(quad: Quad): Frame | null {
  const a = midpoint(quad[0], quad[3]);
  const b = midpoint(quad[1], quad[2]);
  const length = distance(a, b);
  if (!(length > 4)) return null;
  const es = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const down = { x: quad[3].x - quad[0].x + quad[2].x - quad[1].x, y: quad[3].y - quad[0].y + quad[2].y - quad[1].y };
  const across = (-es.y * down.x + es.x * down.y) / 2;
  if (!(Math.abs(across) > 0.5)) return null;
  const sign = Math.sign(across);
  return { origin: a, es, et: { x: -es.y * sign, y: es.x * sign }, length, height: Math.abs(across) };
}

function toPhoto(frame: Frame, s: number, t: number): Point {
  return {
    x: frame.origin.x + frame.es.x * s + frame.et.x * t,
    y: frame.origin.y + frame.es.y * s + frame.et.y * t,
  };
}

const COARSE_ROWS_PER_FRAME = 40;
const COARSE_COLUMNS = 200;
/**
 * Наибольшая высота полоски в высотах рамки. При ошибке углов внутрь рамка бывает заметно уже полоски.
 */
const MAX_BAND = 2.8;
/** Насколько ось полоски отходит от оси рамки, в высотах рамки: у концов и дополнительно посередине. */
const AXIS_REACH = 1.2;
const AXIS_BEND = 0.4;
/** Отличие верхнего поля от нижнего, которое ещё объясняется падением света поперёк полоски (ΔE76). */
const SIDES_FREE = 15;
/** Наибольший наклон оси к рамке и цена её отклонения вбок на одну высоту полоски. */
const AXIS_SLOPE = 0.35;
const AXIS_COST = 0.05;

/**
 * Полоска — это полоса, которая почти на всей длине рамки темнее или цветнее, чем поля по обе
 * стороны от неё, а сами поля похожи друг на друга. Раскрытая книга выгибает лист, поэтому ось
 * полоски — плавная кривая: для каждой высоты полосы она ищется динамическим программированием.
 * Ткань за краем листа и линии рисунка этому условию не отвечают.
 */
function findBand(image: RasterImage, frame: Frame): Band | null {
  const step = frame.height / COARSE_ROWS_PER_FRAME;
  const reach = Math.ceil((AXIS_REACH + AXIS_BEND + 0.9 * MAX_BAND) * COARSE_ROWS_PER_FRAME);
  const rows = 2 * reach + 1;
  const cols = COARSE_COLUMNS;
  const pixels = new Float64Array(rows * cols * 3);
  const known = new Uint8Array(rows * cols);
  for (let i = 0; i < cols; i++) {
    const s = ((i + 0.5) / cols) * frame.length;
    for (let j = 0; j < rows; j++) {
      const p = toPhoto(frame, s, (j - reach) * step);
      if (!inside(image, p.x, p.y)) continue;
      sampleLinear(image, p.x, p.y, pixels, (i * rows + j) * 3);
      known[i * rows + j] = 1;
    }
  }
  const levels: number[] = [];
  for (let k = 0; k < known.length; k += 3) {
    if (known[k]) levels.push(luminance(pixels[k * 3], pixels[k * 3 + 1], pixels[k * 3 + 2]));
  }
  if (levels.length < 50) return null;
  const white = Math.max(0.01, sortedQuantile(Float64Array.from(levels).sort(), 0.9));

  // Накопленные суммы Lab по столбцам: среднее по любому отрезку поперёк полоски за одно вычитание.
  const stride = rows + 1;
  const sums = [0, 1, 2].map(() => new Float64Array(cols * stride));
  const seen = new Float64Array(cols * stride);
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const k = i * rows + j;
      const o = i * stride + j;
      const ok = known[k];
      const lab = ok ? linearToLab(pixels[k * 3] / white, pixels[k * 3 + 1] / white, pixels[k * 3 + 2] / white) : [0, 0, 0];
      for (let c = 0; c < 3; c++) sums[c][o + 1] = sums[c][o] + lab[c];
      seen[o + 1] = seen[o] + ok;
    }
  }
  const [sumL, sumA, sumB] = sums;

  /** Средний Lab строк [from, to) столбца. null — эти строки за краем фото. */
  const mean = (i: number, from: number, to: number): Lab | null => {
    const a = i * stride + bound(from);
    const b = i * stride + bound(to);
    const n = seen[b] - seen[a];
    return n < 1 ? null : [(sumL[b] - sumL[a]) / n, (sumA[b] - sumA[a]) / n, (sumB[b] - sumB[a]) / n];
  };
  /**
   * Насколько полоса высотой h вокруг строки offset похожа в этом столбце на полоску легенды.
   * Обе её половины должны отличаться от любого цвета на переходе между верхним и нижним полем:
   * тогда ни край листа, ни падение света поперёк полоски, ни бумага в зазоре на квадрат не похожи.
   * И половины должны быть одного цвета: полоса «квадраты вместе с бумагой под ними» не подходит.
   */
  const score = (i: number, offset: number, h: number): number => {
    const center = reach + offset;
    const t0 = center - h / 2;
    const t1 = center + h / 2;
    const upper = mean(i, t0 + 0.08 * h, center);
    const lower = mean(i, center, t1 - 0.08 * h);
    // Поле, целиком лежащее за краем фото, заменяется другим.
    const above = mean(i, t0 - 0.4 * h, t0 - 0.08 * h) ?? mean(i, t1 + 0.08 * h, t1 + 0.4 * h);
    const below = mean(i, t1 + 0.08 * h, t1 + 0.4 * h) ?? above;
    if (!upper || !lower || !above || !below) return 0;
    const difference = Math.hypot(upper[0] - lower[0], upper[1] - lower[1], upper[2] - lower[2]);
    const outside = Math.min(distanceToSegment(upper, above, below), distanceToSegment(lower, above, below));
    const contrast = Math.max(0, outside - 0.5 * difference);
    const brighter = Math.max(upper[0], lower[0]) > Math.max(above[0], below[0]) + 2;
    const sides = Math.max(0, Math.hypot(above[0] - below[0], above[1] - below[1], above[2] - below[2]) - SIDES_FREE);
    return (brighter ? -1 : 1) * (contrast / (contrast + 15)) - 0.6 * (sides / (sides + 15));
  };
  const bound = (t: number): number => {
    const i = Math.round(t + 0.5);
    return i < 0 ? 0 : i > rows ? rows : i;
  };

  let best: { score: number; h: number; path: Float64Array; quality: Float64Array } | null = null;
  for (let h = COARSE_ROWS_PER_FRAME / 8; h <= MAX_BAND * COARSE_ROWS_PER_FRAME; h *= 1.15) {
    const found = traceAxis(cols, (frame.length / cols / step) * AXIS_SLOPE, h, (i, offset) => score(i, offset, h));
    if (!best || found.score > best.score) best = { ...found, h };
  }
  if (!best || best.score < MIN_BAND_SCORE) return null;
  const h = best.h * step;
  const xs = Float64Array.from({ length: cols }, (_, i) => ((i + 0.5) / cols) * frame.length);
  const valid = Float64Array.from(best.quality, (value) => (value > MIN_BAND_SCORE ? 1 : 0));
  if (valid.filter(Boolean).length < 0.1 * cols) return null;
  const axis = robustCurve(xs, best.path.map((offset) => offset * step), valid, smoothing(frame.length, h), 0.05 * h);
  const rough = traceEdges(image, frame, tabulate(axis, frame.length, h), h);
  // Второй проход идёт от найденной середины: края и высота первого зависят от грубой оси.
  return rough && traceEdges(image, frame, (s) => (rough.top(s) + rough.bottom(s)) / 2, rough.height);
}

/** Расстояние в Lab от цвета до ближайшей точки отрезка между двумя другими. */
function distanceToSegment(p: Lab, a: Lab, b: Lab): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  const t = length2 > 0 ? clamp(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / length2, 0, 1) : 0;
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1], p[2] - a[2] - t * d[2]);
}

/** Радиус сглаживания вдоль полоски: шире — устойчивее, уже — точнее повторяет изгиб листа. */
const smoothing = (length: number, h: number): number => Math.max(3 * h, 0.14 * length);

/**
 * Путь оси по столбцам с наибольшей суммой оценок. offset — строки от оси рамки.
 * maxStep — наибольший сдвиг между соседними столбцами.
 */
function traceAxis(
  cols: number,
  maxStep: number,
  h: number,
  score: (i: number, offset: number) => number,
): { score: number; path: Float64Array; quality: Float64Array } {
  const move = Math.max(1, 0.08 * h);
  const side = Math.ceil(((AXIS_REACH + AXIS_BEND) * COARSE_ROWS_PER_FRAME) / move);
  const width = 2 * side + 1;
  const jump = Math.max(1, Math.round(maxStep / move));
  const price = (AXIS_COST * move * cols) / h;
  const local = new Float64Array(cols * width).fill(-Infinity);
  const from = new Int32Array(cols * width);
  let previous = new Float64Array(width);
  for (let i = 0; i < cols; i++) {
    const x = (i + 0.5) / cols;
    const range = (AXIS_REACH + AXIS_BEND * 4 * x * (1 - x)) * COARSE_ROWS_PER_FRAME;
    const next = new Float64Array(width).fill(-Infinity);
    for (let j = 0; j < width; j++) {
      const offset = (j - side) * move;
      if (Math.abs(offset) > range) continue;
      let top = -Infinity;
      for (let k = Math.max(0, j - jump); k <= Math.min(width - 1, j + jump); k++) {
        const value = previous[k] - price * Math.abs(k - j);
        if (value > top) {
          top = value;
          from[i * width + j] = k;
        }
      }
      if (top === -Infinity) continue;
      local[i * width + j] = score(i, offset);
      next[j] = top + local[i * width + j];
    }
    previous = next;
  }
  let j = previous.indexOf(Math.max(...previous));
  const total = previous[j] / cols;
  const path = new Float64Array(cols);
  const quality = new Float64Array(cols);
  for (let i = cols - 1; i >= 0; i--) {
    path[i] = (j - side) * move;
    quality[i] = local[i * width + j];
    j = from[i * width + j];
  }
  return { score: total, path, quality };
}

/** Отклонение края от плавной кривой, ещё похожее на напечатанный квадрат, в высотах полоски. */
const EDGE_WOBBLE = 0.07;

/** Точные верхний и нижний края полоски: полоска может быть изогнута вместе с листом. */
function traceEdges(image: RasterImage, frame: Frame, center: (s: number) => number, h: number): Band | null {
  const perUnit = 32;
  const half = Math.round(1.05 * perUnit);
  const count = Math.max(3, Math.ceil(frame.length / (0.5 * h)) + 1);
  const xs = new Float64Array(count);
  const tops = new Float64Array(count);
  const bottoms = new Float64Array(count);
  const topValid = new Float64Array(count);
  const bottomValid = new Float64Array(count);
  const pixel = new Float64Array(3);
  for (let i = 0; i < count; i++) {
    const s = (i / (count - 1)) * frame.length;
    xs[i] = s;
    const profile: LinearRgb[] = [];
    for (let j = -half; j <= half; j++) {
      const sum: LinearRgb = [0, 0, 0];
      for (let k = -8; k <= 8; k++) {
        const p = toPhoto(frame, s + (k / 16) * h, center(s) + (j / perUnit) * h);
        sampleLinear(image, p.x, p.y, pixel, 0);
        for (let c = 0; c < 3; c++) sum[c] += pixel[c] / 17;
      }
      profile.push(sum);
    }
    const edge = (direction: 1 | -1): number | null => {
      // Бумага с этой стороны: самые светлые точки за предполагаемым краем.
      const outer: number[] = [];
      for (let j = Math.round(0.55 * perUnit); j <= half; j++) outer.push(...profile[half + direction * j]);
      const paper = paperColor(Float64Array.from(outer));
      if (!paper) return null;
      const d = profile.map((p) => paperDistance(p[0] / paper[0], p[1] / paper[1], p[2] / paper[2]));
      const level = median(d.slice(half - Math.round(0.28 * perUnit), half + Math.round(0.28 * perUnit) + 1)) / 2;
      if (level < ON_MIN / 2) return null;
      // От самой середины: если ось определена с ошибкой, край полоски может быть совсем рядом.
      for (let j = 0; j < half; j++) {
        const now = d[half + direction * j];
        const next = d[half + direction * (j + 1)];
        if (now >= level && next < level) return ((j + (now - level) / (now - next)) / perUnit) * h;
      }
      return null;
    };
    const up = edge(-1);
    const down = edge(1);
    if (up !== null) {
      tops[i] = center(s) - up;
      topValid[i] = 1;
    }
    if (down !== null) {
      bottoms[i] = center(s) + down;
      bottomValid[i] = 1;
    }
  }
  if (topValid.filter(Boolean).length < 2 || bottomValid.filter(Boolean).length < 2) return null;
  const radius = smoothing(frame.length, h);
  const top = tabulate(robustCurve(xs, tops, topValid, radius, 0.02 * h), frame.length, h);
  const bottom = tabulate(robustCurve(xs, bottoms, bottomValid, radius, 0.02 * h), frame.length, h);
  const heights = Array.from(xs, (s) => bottom(s) - top(s));
  const height = median(heights);
  if (!(Math.min(...heights) > 0.4 * h) || !Number.isFinite(height)) return null;
  let painted = 0;
  let neat = 0;
  for (let i = 0; i < count; i++) {
    if (!topValid[i] && !bottomValid[i]) continue;
    painted++;
    const off = Math.max(Math.abs(tops[i] - top(xs[i])), Math.abs(bottoms[i] - bottom(xs[i])));
    if (topValid[i] && bottomValid[i] && off <= EDGE_WOBBLE * h) neat++;
  }
  const upright: Band = { frame, height, top, bottom, shear: () => 0, straight: neat / painted };
  return { ...upright, shear: estimateShear(image, upright) };
}

/** Кривая по узлам с шагом h/2: локальная регрессия дорога для вызова на каждый пиксель. */
function tabulate(curve: (s: number) => number, length: number, h: number): (s: number) => number {
  const from = -2.5 * h;
  const step = 0.5 * h;
  const nodes = Float64Array.from({ length: Math.ceil((length + 5 * h) / step) + 1 }, (_, i) => curve(from + i * step));
  return (s) => {
    const x = clamp((s - from) / step, 0, nodes.length - 1);
    const i = Math.min(nodes.length - 2, Math.floor(x));
    return nodes[i] + (nodes[i + 1] - nodes[i]) * (x - i);
  };
}

/** Отличие нормированного цвета от бумаги. Светлее бумаги — тоже бумага (ореол, блик). */
function paperDistance(r: number, g: number, b: number): number {
  const lab = linearToLab(r, g, b);
  return Math.hypot(Math.min(0, lab[0] - 100), lab[1], lab[2]);
}

/** Точка выпрямленной полоски: s вдоль, v поперёк (0 — верхний край, 1 — нижний). */
function bandPoint(band: Band, s: number, v: number): Point {
  const shifted = s + band.shear(s) * (v - 0.5) * band.height;
  const top = band.top(shifted);
  return toPhoto(band.frame, shifted, top + v * (band.bottom(shifted) - top));
}

/** Наклон границ: при верном наклоне профиль вдоль полоски самый резкий. */
function estimateShear(image: RasterImage, band: Band): (s: number) => number {
  const step = band.height / 24;
  const rows = 11;
  const pad = 12;
  const cols = Math.min(4000, Math.ceil(band.frame.length / step));
  const width = cols + 2 * pad;
  const values = [0, 1, 2].map(() => new Float64Array(rows * width));
  const pixel = new Float64Array(3);
  const v = (j: number): number => 0.08 + (0.84 * j) / (rows - 1);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < width; i++) {
      const p = bandPoint(band, (i - pad) * step, v(j));
      sampleLinear(image, p.x, p.y, pixel, 0);
      for (let c = 0; c < 3; c++) values[c][j * width + i] = Math.cbrt(pixel[c]);
    }
  }
  const sharpness = (m0: number, m1: number): number => {
    let total = 0;
    const previous = [0, 0, 0];
    for (let i = 0; i < cols; i++) {
      const m = m0 + ((m1 - m0) * i) / cols;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = 0; j < rows; j++) {
          const shift = clamp(Math.round(m * (v(j) - 0.5) * 24), -pad, pad);
          sum += values[c][j * width + i + pad + shift];
        }
        if (i > 0) total += (sum - previous[c]) ** 2;
        previous[c] = sum;
      }
    }
    return total;
  };
  let best = { value: sharpness(0, 0) * 1.03, m0: 0, m1: 0 };
  for (let m0 = -0.4; m0 <= 0.4001; m0 += 0.05) {
    for (let m1 = -0.4; m1 <= 0.4001; m1 += 0.05) {
      if (Math.abs(m1 - m0) > 0.31) continue;
      const value = sharpness(m0, m1);
      if (value > best.value) best = { value, m0, m1 };
    }
  }
  const { m0, m1 } = best;
  return (s) => m0 + (m1 - m0) * clamp(s / band.frame.length, -0.2, 1.2);
}

/* ---------- Бумага поперёк полоски ---------- */

/** Белый над полоской и под ней. */
interface PaperSides {
  above: LinearRgb;
  below: LinearRgb;
}
const BRIGHT: PaperSides = { above: [1, 1, 1], below: [1, 1, 1] };
/** Середины полос бумаги, в высотах полоски от её верхнего края. */
const ABOVE_AT = -(PAPER_NEAR + PAPER_FAR) / 2;
const BELOW_AT = 1 - ABOVE_AT;
/**
 * Раскрытый лист у нижнего края загибается, и свет поперёк полоски падает вдвое. Поэтому стороны
 * могут отличаться по яркости во столько раз и всё ещё обе быть бумагой того же листа.
 */
const SAME_SHEET_RATIO = 0.35;
/** А оттенок у них одинаковый: другой цвет — это обложка, стол или рука (C* одной стороны относительно другой). */
const SAME_SHEET_CHROMA = 9;

/** Одна из сторон может лежать за краем листа или под глубокой тенью — тогда белый берётся с другой. */
function paperSides(above: LinearRgb | null, below: LinearRgb | null): PaperSides | null {
  if (!above || !below) {
    const only = above ?? below;
    return only && { above: only, below: only };
  }
  const [light, dark] = luminance(...above) >= luminance(...below) ? [above, below] : [below, above];
  const [l, a, b] = linearToLab(dark[0] / light[0], dark[1] / light[1], dark[2] / light[2]);
  const ratio = luminance(...dark) / luminance(...light);
  // У тёмного цвета тот же сдвиг каналов даёт меньшую насыщенность, поэтому она приводится к светлоте бумаги.
  const same = ratio >= SAME_SHEET_RATIO && (Math.hypot(a, b) * 100) / l <= SAME_SHEET_CHROMA;
  return same ? { above, below } : { above: light, below: light };
}

/** Белый на высоте v: между сторонами освещённость меняется плавно, поэтому интерполируется логарифм. */
function paperAcross({ above, below }: PaperSides): (v: number) => LinearRgb {
  const logs = above.map((value, c) => Math.log(Math.max(below[c], 1e-4) / Math.max(value, 1e-4)));
  return (v) => {
    const t = clamp((v - ABOVE_AT) / (BELOW_AT - ABOVE_AT), 0, 1);
    return above.map((value, c) => Math.max(value, 1e-4) * Math.exp(logs[c] * t)) as LinearRgb;
  };
}

/** Ширина отрезка, по которому берётся одна оценка бумаги, и радиус сглаживания оценок, в столбцах. */
const PAPER_BIN = 5;
const PAPER_SMOOTH = 1.1 * UNIT;

/**
 * Бумага над каждым столбцом и под ним. Оценки по коротким отрезкам сглаживаются устойчивой кривой:
 * окно пошире взяло бы самое светлое место, а у корешка свет вдоль полоски падает быстро.
 */
function paperAlong(
  pixels: Float64Array,
  known: Uint8Array,
  count: number,
  rows: number,
  row: (v: number) => number,
): PaperSides[] {
  const bins = Math.ceil(count / PAPER_BIN);
  const side = (v0: number, v1: number): (LinearRgb | null)[] =>
    Array.from({ length: bins }, (_, n) => {
      const list: number[] = [];
      for (let i = n * PAPER_BIN; i < Math.min(count, (n + 1) * PAPER_BIN); i++) {
        for (let j = row(v0); j < row(v1); j++) {
          const k = i * rows + j;
          if (known[k]) list.push(pixels[k * 3], pixels[k * 3 + 1], pixels[k * 3 + 2]);
        }
      }
      return paperColor(Float64Array.from(list));
    });
  const above = side(-PAPER_FAR, -PAPER_NEAR);
  const below = side(1 + PAPER_NEAR, 1 + PAPER_FAR);
  const raw = above.map((a, n) => paperSides(a, below[n]));
  const valid = raw.map((sides) => (sides ? 1 : 0));
  if (valid.filter(Boolean).length < 2) return Array.from({ length: count }, () => BRIGHT);
  const middles = raw.map((_, n) => (n + 0.5) * PAPER_BIN);
  const smooth = (key: keyof PaperSides): LinearRgb[] => {
    const curves = [0, 1, 2].map((c) => {
      const values = raw.map((sides) => (sides ? sides[key][c] : 0));
      const level = median(values.filter((_, n) => valid[n]));
      const curve = robustCurve(middles, values, valid, PAPER_SMOOTH, 0.01 * level);
      return middles.map((x) => Math.max(1e-4, curve(x)));
    });
    return middles.map((_, n) => [curves[0][n], curves[1][n], curves[2][n]]);
  };
  const smoothAbove = smooth('above');
  const smoothBelow = smooth('below');
  return Array.from({ length: count }, (_, i) => {
    const x = clamp((i + 0.5) / PAPER_BIN - 0.5, 0, bins - 1);
    const n = Math.min(bins - 2, Math.floor(x));
    const mix = (list: LinearRgb[]): LinearRgb =>
      [0, 1, 2].map((c) => list[n][c] + (list[n + 1][c] - list[n][c]) * (x - n)) as LinearRgb;
    return { above: mix(smoothAbove), below: mix(smoothBelow) };
  });
}

/* ---------- Признаки столбцов ---------- */

function describeColumns(image: RasterImage, band: Band): Columns {
  const step = band.height / UNIT;
  const start = -(END_REACH + 0.5) * band.height;
  const count = Math.ceil((band.frame.length - 2 * start) / step);
  const rows = Math.round((1 + 2 * SIDE) * UNIT);
  const pixels = new Float64Array(count * rows * 3);
  const known = new Uint8Array(count * rows);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < rows; j++) {
      const p = bandPoint(band, start + i * step, (j + 0.5) / UNIT - SIDE);
      if (!inside(image, p.x, p.y)) continue;
      sampleLinear(image, p.x, p.y, pixels, (i * rows + j) * 3);
      known[i * rows + j] = 1;
    }
  }

  const row = (v: number): number => Math.round((v + SIDE) * UNIT);
  const whites = paperAlong(pixels, known, count, rows, row);
  const middleRows = range(row(0.1), row(0.9));
  // Строки у краёв квадрата: значок туда почти не заходит.
  const cleanRows = [...range(row(0.07), row(0.21)), ...range(row(0.79), row(0.93))];
  const aboveRows = range(row(-PAPER_FAR), row(-PAPER_NEAR));
  const belowRows = range(row(1 + PAPER_NEAR), row(1 + PAPER_FAR));
  const half = new Float64Array(count);
  const upper = new Float64Array(count);
  const clean = new Float64Array(count);
  const side = new Float64Array(count);
  const colors = [new Float64Array(count), new Float64Array(count), new Float64Array(count)];
  const labs = new Float64Array(rows * 3);
  const d = new Float64Array(rows);
  for (let i = 0; i < count; i++) {
    const white = paperAcross(whites[i]);
    for (let j = 0; j < rows; j++) {
      const k = (i * rows + j) * 3;
      const paper = white((j + 0.5) / UNIT - SIDE);
      const lab = linearToLab(pixels[k] / paper[0], pixels[k + 1] / paper[1], pixels[k + 2] / paper[2]);
      labs.set(lab, j * 3);
      d[j] = Math.hypot(Math.min(0, lab[0] - 100), lab[1], lab[2]);
    }
    const middle = Float64Array.from(middleRows, (j) => d[j]).sort();
    half[i] = sortedQuantile(middle, 0.5);
    upper[i] = sortedQuantile(middle, 0.75);
    clean[i] = median(cleanRows.map((j) => d[j]));
    side[i] = Math.min(median(aboveRows.map((j) => d[j])), median(belowRows.map((j) => d[j])));
    for (let c = 0; c < 3; c++) colors[c][i] = median(cleanRows.map((j) => labs[j * 3 + c]));
  }

  // Зазор между квадратами светлый по всей высоте. Светлый значок гасит только середину столбца
  // (75-й процентиль остаётся тёмным), тёмный значок не меняет медиану, поэтому берётся минимум.
  const dips = [half, upper, clean].map(dipProfile);
  const evidence = new Float64Array(count);
  const near = Math.round(0.1 * UNIT);
  for (let i = near; i < count - near; i++) {
    const gap = Math.min(dips[0][i], dips[1][i], dips[2][i]);
    const jump = Math.hypot(...colors.map((channel) => channel[i + near] - channel[i - near]));
    evidence[i] = Math.max(gap, 0.85 * Math.min(1, jump / 15));
  }
  const threshold = clamp(2 * median(side) + 2, ON_MIN, ON_MAX);
  const on = Uint8Array.from(clean, (value, i) => (value > threshold && value > SIDE_CONTRAST * side[i] ? 1 : 0));
  return { start, step, count, clean, evidence, on, threshold, whites };
}

/** Относительная глубина провала 0..1: насколько столбец ближе к бумаге, чем соседи слева и справа. */
function dipProfile(values: Float64Array): Float64Array {
  const near = Math.round(0.12 * UNIT);
  const far = Math.round(0.4 * UNIT);
  return Float64Array.from(values, (value, i) => {
    if (i < far || i >= values.length - far) return 0;
    const left = median(values.subarray(i - far, i - near + 1));
    const right = median(values.subarray(i + near, i + far + 1));
    const level = Math.min(left, right);
    return clamp((level - value) / Math.max(5, 0.6 * level), 0, 1);
  });
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
}

/* ---------- Концы полоски и деление на квадраты ---------- */

/** Столбцы, где ищутся квадраты: рамка с запасом по концам. */
function searchRange({ count, start, step }: Columns, band: Band): [number, number] {
  const reach = END_REACH * band.height;
  return [
    Math.max(0, Math.floor((-reach - start) / step)),
    Math.min(count, Math.ceil((band.frame.length + reach - start) / step)),
  ];
}

/** Непрерывные отрезки столбцов, отмеченных в on. */
function paintedRuns(on: ArrayLike<number | boolean>, [first, last]: [number, number]): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = first; i < last; ) {
    if (!on[i]) {
      i++;
      continue;
    }
    let end = i;
    while (end < last && on[end]) end++;
    if (end - i >= 0.25 * UNIT) runs.push([i, end]);
    i = end;
  }
  return runs;
}

/** Первый и последний столбец полоски. Бледный квадрат в середине цепочку не рвёт. */
function findExtent(columns: Columns, band: Band): [number, number] | null {
  const runs = paintedRuns(columns.on, searchRange(columns, band));
  let best: [number, number] | null = null;
  let current: [number, number] | null = null;
  for (const run of runs) {
    const gap = current ? run[0] - current[1] : 0;
    const long = current !== null && Math.min(run[1] - run[0], current[1] - current[0]) >= 0.6 * UNIT;
    if (current && (gap <= 0.6 * UNIT || (long && gap <= 2.3 * UNIT))) current = [current[0], run[1]];
    else current = [run[0], run[1]];
    if (!best || current[1] - current[0] > best[1] - best[0]) best = current;
  }
  return best && best[1] - best[0] >= 0.5 * UNIT ? best : null;
}

/** Квадраты считаются стоящими раздельно, если между ними не меньше этой доли высоты чистой бумаги. */
const APART_GAP = 0.18 * UNIT;
/** Край отдельного квадрата резкий: на таком расстоянии от него уже почти полный цвет и почти бумага. */
const EDGE_REACH = Math.round(0.1 * UNIT);

/**
 * Квадраты с широкими промежутками: каждый — отдельный отрезок. Ширины и шаг у них почти одинаковые,
 * края резкие (этим они отличаются от складок ткани). Пропущенный бледный квадрат виден как двойной шаг.
 * null — квадраты стоят вплотную или это не легенда.
 */
function separateSquares(columns: Columns, band: Band): Split | null {
  const { clean } = columns;
  const [first, last] = searchRange(columns, band);
  // Уровень чистой бумаги внутри полоски: если квадраты стоят раздельно, её там не меньше пятой части.
  const paper = sortedQuantile(clean.slice(first, last).sort(), 0.15);
  const limit = Math.max(columns.threshold, 2 * paper + 2);
  const all = paintedRuns(Array.from(clean, (value, i) => value > limit && columns.on[i]), [first, last]);
  if (all.length < MIN_CONFIDENT_COUNT) return null;
  const width = median(all.map(([a, b]) => b - a));
  const regular = all.filter(([a, b]) => Math.abs(b - a - width) <= WIDTH_TOLERANCE * width);
  if (regular.length < MIN_CONFIDENT_COUNT || regular.length < 0.7 * all.length) return null;
  if (width < PITCH_MIN * UNIT || width > PITCH_MAX * UNIT) return null;
  const center = ([a, b]: [number, number]): number => (a + b) / 2;
  const steps = regular.slice(1).map((run, i) => center(run) - center(regular[i]));
  const pitch = median(steps);
  if (pitch - width < APART_GAP) return null;

  // Самая длинная цепочка с ровным шагом. Чужая легенда за промежутком в неё не попадает.
  let best: { edges: [number, number][]; seen: number } = { edges: [], seen: 0 };
  let current = { edges: [regular[0]], seen: 1 };
  steps.forEach((step, i) => {
    const jump = Math.round(step / pitch);
    if (Math.abs(step / pitch - jump) <= WIDTH_TOLERANCE && (jump === 1 || jump === 2)) {
      const middle = center(regular[i]) + step / 2;
      if (jump === 2) current.edges.push([middle - width / 2, middle + width / 2]);
      current.edges.push(regular[i + 1]);
      current.seen++;
    } else {
      if (current.seen > best.seen) best = current;
      current = { edges: [regular[i + 1]], seen: 1 };
    }
  });
  if (current.seen > best.seen) best = current;
  const { edges, seen } = best;
  if (seen < MIN_CONFIDENT_COUNT) return null;

  const at = (x: number): number => clean[clamp(Math.round(x), 0, columns.count - 1)];
  const sharp = edges.filter(([a, b]) => {
    const level = median(clean.subarray(Math.round(a + 0.2 * width), Math.round(b - 0.2 * width)));
    const inner = Math.min(at(a + EDGE_REACH), at(b - EDGE_REACH));
    const outer = Math.max(at(a - EDGE_REACH), at(b + EDGE_REACH));
    return inner - outer >= 0.6 * level;
  }).length;
  if (sharp < 0.7 * seen) return null;
  return { bounds: boundsOf(edges, pitch), edges, score: sharp / seen, visible: seen / edges.length, even: true };
}

/** Границы ячеек посередине промежутков между отдельными квадратами. */
function boundsOf(edges: [number, number][], pitch: number): number[] {
  const margin = (pitch - median(edges.map(([a, b]) => b - a))) / 2;
  const inner = edges.slice(1).map(([a], i) => (edges[i][1] + a) / 2);
  return [edges[0][0] - margin, ...inner, edges[edges.length - 1][1] + margin];
}

const ends = ({ bounds }: Split): [number, number] => [bounds[0], bounds[bounds.length - 1]];

/** Шаг меняется от квадрата к квадрату не больше чем во столько раз; SPREAD — обычный разброс (в логарифме). */
const PITCH_JUMP = 1.2;
const PITCH_SPREAD = 0.09;
const PITCH_PRICE = 0.06;
/** Во сколько раз могут отличаться самый широкий и самый узкий квадраты полоски. */
const PITCH_RANGE = 1.9;

/**
 * Деление динамическим программированием. Границы ищутся цепочкой: каждая следующая — примерно через
 * такой же шаг, как предыдущая, там, где лучше всего виден зазор или смена цвета. Постоянный шаг не
 * требуется: при съёмке под углом дальние квадраты мельче, а у корешка лист уходит вниз и они сжаты.
 * Каждая граница платит за себя, иначе мелкое деление выигрывало бы числом границ.
 *
 * Начать и закончить цепочка может не у самых концов полоски: тень у корешка бывает неотличима от
 * краски, и к первому квадрату прирастает кусок бумаги.
 */
function segment(columns: Columns, extent: [number, number]): Split | null {
  const { evidence } = columns;
  const [from, to] = extent;
  const length = to - from;
  const single: Split | null =
    length <= 1.45 * UNIT ? { bounds: [...extent], score: BOUNDARY_VISIBLE, visible: 1, even: true } : null;
  const least = Math.round(0.55 * UNIT);
  const most = Math.round(PITCH_MAX * UNIT);
  const widths = most - least + 1;
  const size = length + 1;
  // best[x, w] — лучшая цепочка с границей в x, последний квадрат которой имеет ширину w.
  const best = new Float64Array(size * widths).fill(-Infinity);
  const back = new Int32Array(size * widths).fill(-1);
  const slack = Math.round(END_SLACK * UNIT);
  const opening = (x: number): number => endValue(columns, from + x, 1);
  const price = (w: number, before: number): number => PITCH_PRICE * (Math.log(w / before) / PITCH_SPREAD) ** 2;
  for (let x = least; x < size; x++) {
    for (let w = least; w <= Math.min(most, x); w++) {
      const y = x - w;
      let top = y <= slack ? opening(y) : -Infinity;
      let source = -1;
      if (y >= least) {
        const low = Math.max(least, Math.ceil(w / PITCH_JUMP));
        const high = Math.min(most, Math.floor(w * PITCH_JUMP));
        for (let before = low; before <= high; before++) {
          const value = best[y * widths + before - least];
          if (value === -Infinity) continue;
          const total = value + evidence[from + y] - BOUNDARY_VISIBLE - price(w, before);
          if (total > top) {
            top = total;
            source = before;
          }
        }
      }
      best[x * widths + w - least] = top;
      back[x * widths + w - least] = source;
    }
  }
  let end = { value: -Infinity, x: 0, w: 0 };
  for (let x = Math.max(least, size - 1 - slack); x < size; x++) {
    for (let w = least; w <= Math.min(most, x); w++) {
      const value = best[x * widths + w - least] + endValue(columns, from + x, -1);
      if (value > end.value) end = { value, x, w };
    }
  }
  if (end.value === -Infinity) return single;
  const bounds: number[] = [from + end.x];
  for (let { x, w } = end; w > 0; ) {
    const before = back[x * widths + w - least];
    x -= w;
    w = before;
    bounds.unshift(from + x);
  }
  const inner = bounds.slice(1, -1);
  if (!inner.length) return single;
  const values = inner.map((b) => evidence[b]);
  const cells = bounds.slice(1).map((b, i) => b - bounds[i]);
  const split: Split = {
    bounds,
    score: values.reduce((a, b) => a + b, 0) / values.length - (0.5 * countMissed(evidence, bounds)) / bounds.length,
    visible: values.filter((v) => v >= BOUNDARY_VISIBLE).length / values.length,
    even: Math.max(...cells) <= PITCH_RANGE * Math.min(...cells) && isSmooth(cells),
  };
  return !single || split.score > single.score ? split : single;
}

/** Насколько далеко от концов полоски может стоять первая или последняя граница, в высотах. */
const END_SLACK = 1.2;

/**
 * Похож ли столбец x на край полоски: с внутренней стороны (direction) краска, с внешней бумага.
 * Чем больше отличие, тем лучше.
 */
function endValue({ clean, threshold }: Columns, x: number, direction: 1 | -1): number {
  const mean = (from: number, to: number): number => {
    let sum = 0;
    for (let d = from; d < to; d++) sum += clean[clamp(Math.round(x + d), 0, clean.length - 1)];
    return sum / (to - from);
  };
  const near = Math.round(0.08 * UNIT);
  const far = Math.round(0.5 * UNIT);
  const inner = direction > 0 ? mean(near, far) : mean(-far, -near);
  const outer = direction > 0 ? mean(-far, -near) : mean(near, far);
  return clamp((inner - outer) / Math.max(2 * threshold, inner), -1, 1);
}

/** Ширина каждого квадрата близка к средней ширине соседей. */
function isSmooth(cells: number[]): boolean {
  return cells.every((width, i) => {
    const near = cells.slice(Math.max(0, i - 2), i + 3);
    return Math.abs(width - median(near)) <= WIDTH_TOLERANCE * median(near);
  });
}

/** Явные границы, которые деление не использовало. */
function countMissed(evidence: Float64Array, bounds: number[]): number {
  let missed = 0;
  for (let i = 1; i < bounds.length; i++) {
    const margin = Math.round(0.2 * (bounds[i] - bounds[i - 1]));
    let peak = 0;
    for (let x = bounds[i - 1] + margin; x <= bounds[i] - margin; x++) peak = Math.max(peak, evidence[x]);
    if (peak > 0.75) missed++;
  }
  return missed;
}

function evenBounds(extent: readonly [number, number], n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => extent[0] + ((extent[1] - extent[0]) * i) / n);
}

/** Границы поставлены по расчёту, а не по фото. */
function guessedSplit(bounds: number[]): Split {
  return { bounds, score: 0, visible: 0, even: true };
}

/**
 * Найденное число не совпало с ожидаемым. Если не хватает одного-двух квадратов и на конце полоски
 * есть слабый след (очень бледный квадрат), полоска продолжается. Иначе — поровну на count.
 */
function extendToCount(columns: Columns, split: Split, count: number): Split {
  if (split.edges) return extendApart(columns, split.edges, count) ?? guessedSplit(evenBounds(ends(split), count));
  const bounds = [...split.bounds];
  const pitch = median(bounds.slice(1).map((b, i) => b - bounds[i]));
  const missing = count - (bounds.length - 1);
  if (split.visible >= MIN_VISIBLE_SHARE && missing >= 1 && missing <= 2) {
    const trace = (from: number, to: number): number => {
      const a = Math.round(Math.min(from, to) + 0.2 * pitch);
      const b = Math.round(Math.max(from, to) - 0.2 * pitch);
      return a < 0 || b >= columns.count ? 0 : median(columns.clean.subarray(a, b));
    };
    for (let i = 0; i < missing; i++) {
      const head = trace(bounds[0] - pitch, bounds[0]);
      const tail = trace(bounds[bounds.length - 1], bounds[bounds.length - 1] + pitch);
      if (Math.max(head, tail) < 0.5 * columns.threshold) break;
      if (head > tail) bounds.unshift(bounds[0] - pitch);
      else bounds.push(bounds[bounds.length - 1] + pitch);
    }
    if (bounds.length - 1 === count) return guessedSplit(bounds);
  }
  const extent = [split.bounds[0], split.bounds[split.bounds.length - 1]] as const;
  return guessedSplit(evenBounds(extent, count));
}

/** То же для отдельных квадратов: недостающие ставятся через шаг с того конца, где след краски заметнее. */
function extendApart(columns: Columns, found: [number, number][], count: number): Split | null {
  if (count < found.length || count > found.length + 2) return null;
  const edges = [...found];
  const width = median(edges.map(([a, b]) => b - a));
  const pitch = median(edges.slice(1).map(([a], i) => a - edges[i][0]));
  const trace = ([a, b]: [number, number]): number =>
    a < 0 || b >= columns.count ? 0 : median(columns.clean.subarray(Math.round(a + 0.2 * width), Math.round(b - 0.2 * width)));
  while (edges.length < count) {
    const head: [number, number] = [edges[0][0] - pitch, edges[0][0] - pitch + width];
    const tail: [number, number] = [edges[edges.length - 1][0] + pitch, edges[edges.length - 1][0] + pitch + width];
    if (trace(head) > trace(tail)) edges.unshift(head);
    else edges.push(tail);
  }
  return { ...guessedSplit(boundsOf(edges, pitch)), edges };
}

/* ---------- Границы и цвет квадратов ---------- */

function measureSquares(image: RasterImage, band: Band, columns: Columns, split: Split): LegendSquare[] {
  const { bounds } = split;
  const sAt = (column: number): number => columns.start + column * columns.step;
  // У расчётных границ нет зазоров, по которым можно найти края, поэтому квадрат занимает всю ячейку.
  const edges = split.edges ?? (split.visible > 0 ? squareEdges(columns, bounds) : bounds.slice(1).map((b, i) => [bounds[i], b]));
  return edges.map(([a, b]) => {
    const middle = clamp(Math.round((a + b) / 2), 0, columns.count - 1);
    const s0 = sAt(a);
    const s1 = sAt(b);
    const quad: Quad = [
      bandPoint(band, s0, 0),
      bandPoint(band, s1, 0),
      bandPoint(band, s1, 1),
      bandPoint(band, s0, 1),
    ];
    return { quad, measurement: measureSquare(image, quad, columns.whites[middle]) };
  });
}

/** Края квадрата внутри ячейки: отличие от бумаги падает до половины. Выбросы заменяются типичным отступом. */
function squareEdges(columns: Columns, bounds: number[]): [number, number][] {
  const { clean } = columns;
  const at = (x: number): number => clean[clamp(Math.round(x), 0, columns.count - 1)];
  const inset = (from: number, to: number): number => {
    const width = Math.abs(to - from);
    const direction = Math.sign(to - from);
    const core: number[] = [];
    for (let x = 0.25 * width; x <= 0.75 * width; x++) core.push(at(from + direction * x));
    const level = median(core) / 2;
    if (level < ON_MIN / 2) return NaN;
    for (let x = 0.35 * width; x > 0; x--) {
      if (at(from + direction * x) < level) return clamp(x + 0.5, 0, 0.3 * width);
    }
    return 0;
  };
  const heads: number[] = [];
  const tails: number[] = [];
  for (let i = 1; i < bounds.length; i++) {
    heads.push(inset(bounds[i - 1], bounds[i]));
    tails.push(inset(bounds[i], bounds[i - 1]));
  }
  // outer — крайний квадрат: снаружи от него бумага, а не сосед, поэтому его собственный край надёжен.
  const settle = (values: number[], outer: number): number[] => {
    const known = values.filter(Number.isFinite);
    const typical = known.length ? median(known) : 0;
    return values.map((v, i) => (Number.isFinite(v) && (i === outer || Math.abs(v - typical) <= 0.08 * UNIT) ? v : typical));
  };
  const head = settle(heads, 0);
  const tail = settle(tails, tails.length - 1);
  return head.map((h, i) => [bounds[i] + h, bounds[i + 1] - tail[i]]);
}

/** Какую часть шага занимает типичный квадрат. */
function fillShare(columns: Columns, bounds: number[]): number {
  return median(squareEdges(columns, bounds).map(([a, b], i) => (b - a) / (bounds[i + 1] - bounds[i])));
}

/**
 * Среди ячеек много бумажных, стоящих между закрашенными: это раздельные квадраты, у которых
 * за квадраты приняты и промежутки.
 */
function hasPaperCells({ clean }: Columns, bounds: number[]): boolean {
  const levels = bounds.slice(1).map((b, i) => {
    const margin = 0.25 * (b - bounds[i]);
    return median(clean.subarray(Math.round(bounds[i] + margin), Math.round(b - margin)));
  });
  const paper = levels.filter((level, i) => i > 0 && i < levels.length - 1 && level < 0.2 * Math.min(levels[i - 1], levels[i + 1]));
  return paper.length > 0.2 * levels.length;
}

/** Цвет квадрата: центральная зона без пикселей значка. */
function measureSquare(image: RasterImage, quad: Quad, sides: PaperSides): LegendSquare['measurement'] {
  const white = paperAcross(sides);
  const m = (1 - SQUARE_ZONE) / 2;
  const zone = subQuad(quad, m, m, 1 - m, 1 - m);
  const labs = zoneLabs(image, zone, (v) => white(m + v * SQUARE_ZONE));
  // Рамка у края квадрата, где значка нет, подсказывает цвет фона.
  const near = 0.1;
  const rim = zoneLabs(
    image,
    subQuad(quad, near, near, 1 - near, 1 - near),
    (v) => white(near + v * (1 - 2 * near)),
    (u, v) => Math.min(u, v, 1 - u, 1 - v) < 0.12,
  );
  const measured = buildMeasurement(backgroundPixels(labs, rim.length ? medianLab(rim) : null), white(0.5), zone);
  // Значок внутри квадрата не отличить от пятна блика, поэтому верим только одному: печать не бывает ярче бумаги.
  if (isPrintGlare(sampleZone(image, zone), white(0.5))) measured.flags.push('glare');
  return measured;
}

/** Полоска не найдена: рамка делится поровну на count. Без count возвращать нечего. */
function splitFrame(image: RasterImage, quad: Quad, count: number | undefined): LegendDetection {
  if (count === undefined) return { squares: [], confident: false, detectedCount: 0 };
  const h = quadHomography(quad);
  const squares: LegendSquare[] = [];
  for (let i = 0; i < count; i++) {
    const square = rectQuad(h, i / count, 0, (i + 1) / count, 1);
    const beside = (v0: number, v1: number): LinearRgb | null =>
      paperColor(sampleZone(image, rectQuad(h, i / count, v0, (i + 1) / count, v1)));
    const sides = paperSides(beside(-PAPER_FAR, -PAPER_NEAR), beside(1 + PAPER_NEAR, 1 + PAPER_FAR)) ?? BRIGHT;
    squares.push({ quad: square, measurement: measureSquare(image, square, sides) });
  }
  return { squares, confident: false, detectedCount: 0 };
}
