/** Легенда страницы: поиск полоски внутри примерной рамки, деление на квадраты, измерение (ТЗ 6.2–6.4). */
import { linearToLab, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { distance, inside, midpoint, quadHomography, rectQuad, sampleLinear, subQuad } from './geometry.ts';
import {
  backgroundPixels,
  buildMeasurement,
  combineSides,
  medianLab,
  normalizedLabs,
  paperColor,
  sampleZone,
} from './measure.ts';
import { clamp, median, robustCurve, sortedQuantile } from './stats.ts';
import type { LegendDetection, LegendSquare, LegendStrip, Point, Quad, RasterImage } from './types.ts';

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
/** Полоска обязана занимать большую часть рамки, иначе найден посторонний предмет. */
const MIN_FRAME_SHARE = 0.6;
/** Зазоры в легенде тонкие: квадрат занимает не меньше этой доли шага. У складок ткани — около половины. */
const MIN_FILL = 0.65;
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
}

interface Split {
  /** Границы ячеек в столбцах, на одну больше, чем квадратов. */
  bounds: number[];
  score: number;
  /** Доля границ, которые видны на фото. */
  visible: number;
  /** Ширины ячеек не отходят от ожидаемого шага больше чем на WIDTH_TOLERANCE. */
  even: boolean;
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
  for (const scale of FRAME_SCALES) {
    const height = frame.height * scale;
    if (scale > 1 && height > 0.5 * frame.length) break;
    const band = findBand(image, { ...frame, height });
    if (!band) continue;
    const columns = describeColumns(image, band);
    const extent = findExtent(columns, band);
    if (!extent) continue;
    const split = segment(columns, extent, band);
    const squares = split ? split.bounds.length - 1 : 0;
    const confident =
      split !== null &&
      split.visible >= MIN_VISIBLE_SHARE &&
      split.score >= BOUNDARY_VISIBLE &&
      split.even &&
      (extent[1] - extent[0]) * columns.step >= MIN_FRAME_SHARE * frame.length &&
      (squares >= MIN_CONFIDENT_COUNT || squares === count) &&
      fillShare(columns, split.bounds) >= MIN_FILL;
    const found = { band, columns, extent, split, confident };
    if (confident && (count === undefined || squares === count)) return found;
    if (!best || (confident && !best.confident)) best = found;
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

/**
 * Полоска — это прямая полоса, которая почти на всей длине рамки темнее или цветнее, чем поля
 * по обе стороны от неё, а сами поля похожи друг на друга. Перебираются положение оси у начала
 * и у конца рамки и высота полосы. Ткань за краем листа и линии рисунка этому условию не отвечают.
 */
function findBand(image: RasterImage, frame: Frame): Band | null {
  const step = frame.height / COARSE_ROWS_PER_FRAME;
  const reach = Math.ceil((0.55 + 0.9 * MAX_BAND) * COARSE_ROWS_PER_FRAME);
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

  const score = (startCenter: number, endCenter: number, h: number, skip = 1): number => {
    let total = 0;
    for (let i = 0; i < cols; i += skip) {
      const center = reach + startCenter + ((endCenter - startCenter) * (i + 0.5)) / cols;
      const base = i * stride;
      const t0 = center - h / 2;
      const t1 = center + h / 2;
      const a0 = base + bound(t0 + 0.08 * h);
      const a1 = base + bound(t1 - 0.08 * h);
      const b0 = base + bound(t0 - 0.4 * h);
      const b1 = base + bound(t0 - 0.08 * h);
      const c0 = base + bound(t1 + 0.08 * h);
      const c1 = base + bound(t1 + 0.4 * h);
      const na = seen[a1] - seen[a0];
      const nb = seen[b1] - seen[b0];
      const nc = seen[c1] - seen[c0];
      if (na < 1 || nb + nc < 1) continue;
      const la = (sumL[a1] - sumL[a0]) / na;
      const aa = (sumA[a1] - sumA[a0]) / na;
      const ba = (sumB[a1] - sumB[a0]) / na;
      // Поле, целиком лежащее за краем фото, заменяется другим.
      const useB = nb >= 1 ? 1 : 0;
      const useC = nc >= 1 ? 1 : 0;
      const nb1 = useB ? nb : nc;
      const nc1 = useC ? nc : nb;
      const [p0, p1] = useB ? [b0, b1] : [c0, c1];
      const [q0, q1] = useC ? [c0, c1] : [b0, b1];
      const lb = (sumL[p1] - sumL[p0]) / nb1;
      const ab = (sumA[p1] - sumA[p0]) / nb1;
      const bb = (sumB[p1] - sumB[p0]) / nb1;
      const lc = (sumL[q1] - sumL[q0]) / nc1;
      const ac = (sumA[q1] - sumA[q0]) / nc1;
      const bc = (sumB[q1] - sumB[q0]) / nc1;
      const db = Math.sqrt((la - lb) ** 2 + (aa - ab) ** 2 + (ba - bb) ** 2);
      const dc = Math.sqrt((la - lc) ** 2 + (aa - ac) ** 2 + (ba - bc) ** 2);
      const dSides = Math.sqrt((lb - lc) ** 2 + (ab - ac) ** 2 + (bb - bc) ** 2);
      const contrast = Math.min(db, dc);
      const brighter = la > Math.min(lb, lc) + 2;
      total += (brighter ? -1 : 1) * (contrast / (contrast + 15)) - 0.6 * (dSides / (dSides + 15));
    }
    return (total * skip) / cols;
  };
  const bound = (t: number): number => {
    const i = Math.round(t + 0.5);
    return i < 0 ? 0 : i > rows ? rows : i;
  };

  // Ось полоски при ошибке рамки до половины её высоты не выходит за половину высоты рамки.
  const range = 0.55 * COARSE_ROWS_PER_FRAME;
  let best = { score: -Infinity, a: 0, b: 0, h: 0 };
  for (let h = COARSE_ROWS_PER_FRAME / 8; h <= MAX_BAND * COARSE_ROWS_PER_FRAME; h *= 1.15) {
    const move = Math.max(1, 0.14 * h);
    for (let a = -Math.floor(range / move) * move; a <= range; a += move) {
      for (let b = -Math.floor(range / move) * move; b <= range; b += move) {
        const value = score(a, b, h, 2);
        if (value > best.score) best = { score: value, a, b, h };
      }
    }
  }
  if (best.score < MIN_BAND_SCORE) return null;
  best.score = score(best.a, best.b, best.h);
  for (let move = Math.max(1, 0.07 * best.h); move >= 0.5; move /= 2) {
    for (let improved = true; improved; ) {
      improved = false;
      for (const [da, db, dh] of [
        [move, 0, 0],
        [-move, 0, 0],
        [0, move, 0],
        [0, -move, 0],
        [0, 0, move],
        [0, 0, -move],
      ]) {
        const next = { a: best.a + da, b: best.b + db, h: best.h + dh };
        if (next.h < 3) continue;
        const value = score(next.a, next.b, next.h);
        if (value > best.score + 1e-9) {
          best = { score: value, ...next };
          improved = true;
        }
      }
    }
  }
  const slope = ((best.b - best.a) * step) / frame.length;
  return traceEdges(image, frame, (s) => best.a * step + slope * s, best.h * step);
}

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
  const radius = Math.max(5 * h, 0.4 * frame.length);
  const top = tabulate(robustCurve(xs, tops, topValid, radius, 0.02 * h), frame.length, h);
  const bottom = tabulate(robustCurve(xs, bottoms, bottomValid, radius, 0.02 * h), frame.length, h);
  const heights = Array.from(xs, (s) => bottom(s) - top(s));
  const height = median(heights);
  if (!(Math.min(...heights) > 0.4 * h) || !Number.isFinite(height)) return null;
  const straight: Band = { frame, height, top, bottom, shear: () => 0 };
  return { ...straight, shear: estimateShear(image, straight) };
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
  // Бумага по бокам в узлах через четверть высоты, окно — полторы высоты.
  const nodeStep = UNIT / 4;
  const nodes: LinearRgb[] = [];
  for (let n = 0; n * nodeStep < count + nodeStep; n++) {
    const middle = n * nodeStep;
    const side = (v0: number, v1: number): LinearRgb | null => {
      const list: number[] = [];
      for (let i = Math.max(0, middle - 30); i < Math.min(count, middle + 30); i += 2) {
        for (let j = row(v0); j < row(v1); j++) {
          const k = i * rows + j;
          if (known[k]) list.push(pixels[k * 3], pixels[k * 3 + 1], pixels[k * 3 + 2]);
        }
      }
      return paperColor(Float64Array.from(list));
    };
    nodes.push(
      combineSides(side(-PAPER_FAR, -PAPER_NEAR), side(1 + PAPER_NEAR, 1 + PAPER_FAR)) ?? nodes[n - 1] ?? [1, 1, 1],
    );
  }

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
    const n = Math.min(nodes.length - 2, Math.floor(i / nodeStep));
    const f = i / nodeStep - n;
    const paper = [0, 1, 2].map((c) => nodes[n][c] * (1 - f) + nodes[n + 1][c] * f);
    for (let j = 0; j < rows; j++) {
      const k = (i * rows + j) * 3;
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
  return { start, step, count, clean, evidence, on, threshold };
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

/** Первый и последний столбец полоски. Бледный квадрат в середине цепочку не рвёт. */
function findExtent(columns: Columns, band: Band): [number, number] | null {
  const { on, count } = columns;
  const reach = END_REACH * band.height;
  const first = Math.max(0, Math.floor((-reach - columns.start) / columns.step));
  const last = Math.min(count, Math.ceil((band.frame.length + reach - columns.start) / columns.step));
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

/**
 * Деление динамическим программированием. Шаг квадратов почти постоянен, поэтому границы ищутся
 * цепочкой: каждая следующая — примерно через шаг, там, где лучше всего виден зазор или смена цвета.
 * Шаг перебирается; побеждает тот, у которого границы в среднем видны лучше и не пропущены явные.
 *
 * При съёмке под углом дальние квадраты мельче: их высота падает как 1/z, а шаг вдоль полоски —
 * как степень высоты от первой до второй. Поэтому перебирается и показатель степени.
 */
function segment(columns: Columns, extent: [number, number], band: Band): Split | null {
  const length = extent[1] - extent[0];
  const scale = (x: number): number => {
    const s = columns.start + x * columns.step;
    return clamp((band.bottom(s) - band.top(s)) / band.height, 0.5, 2);
  };
  const ratio = scale(extent[1]) / scale(extent[0]);
  const powers = Math.abs(Math.log(ratio)) < 0.06 ? [0] : [0, 1, 2];
  let best: Split | null =
    length <= 1.45 * UNIT ? { bounds: [...extent], score: BOUNDARY_VISIBLE, visible: 1, even: true } : null;
  let bestPitch: (x: number) => number = () => length;
  for (const power of powers) {
    const factors = Float64Array.from({ length: extent[1] + 1 }, (_, x) => scale(x) ** power);
    for (let pitch = PITCH_MIN * UNIT; pitch <= PITCH_MAX * UNIT; pitch *= 1.02) {
      if (length < 1.5 * pitch) break;
      const pitchAt = (x: number): number => pitch * factors[Math.round(x)];
      const split = chain(columns.evidence, extent, pitchAt);
      if (split && (!best || split.score > best.score)) {
        best = split;
        bestPitch = pitchAt;
      }
    }
  }
  if (!best || best.bounds.length < 5) return best;
  // Второй проход: шаг берётся по найденным квадратам, он плавно меняется из-за изгиба листа.
  const { bounds } = best;
  const widths = bounds.slice(1).map((b, i) => b - bounds[i]);
  const centers = bounds.slice(1).map((b, i) => (b + bounds[i]) / 2);
  const local = robustCurve(centers, widths, widths.map(() => 1), length, 0.02 * UNIT);
  const table = Float64Array.from({ length: Math.ceil(length / 10) + 2 }, (_, i) => {
    const x = Math.min(extent[1], extent[0] + 10 * i);
    return clamp(local(x), 0.75 * bestPitch(x), 1.3 * bestPitch(x));
  });
  const refined = chain(columns.evidence, extent, (x) => {
    const t = (x - extent[0]) / 10;
    const i = Math.floor(t);
    return table[i] + (table[i + 1] - table[i]) * (t - i);
  });
  return refined && refined.score >= best.score ? refined : best;
}

function chain(evidence: Float64Array, extent: [number, number], pitchAt: (x: number) => number): Split | null {
  const [from, to] = extent;
  const size = to - from + 1;
  const score = new Float64Array(size).fill(-Infinity);
  const back = new Int32Array(size).fill(-1);
  score[0] = 0;
  for (let x = 1; x < size; x++) {
    const pitch = pitchAt(from + x);
    const reward = x === size - 1 ? 0 : evidence[from + x];
    const low = Math.max(0, x - Math.floor(1.24 * pitch));
    const high = x - Math.ceil(0.76 * pitch);
    for (let y = low; y <= high; y++) {
      if (score[y] === -Infinity) continue;
      const deviation = (x - y - pitch) / (0.08 * pitch);
      // Каждая граница платит за себя, иначе мелкое деление выигрывало бы числом границ.
      const value = score[y] + reward - BOUNDARY_VISIBLE - 0.06 * deviation * deviation;
      if (value > score[x]) {
        score[x] = value;
        back[x] = y;
      }
    }
  }
  if (back[size - 1] < 0) return null;
  const bounds: number[] = [];
  for (let x = size - 1; x >= 0; x = back[x]) {
    bounds.push(from + x);
    if (x === 0) break;
  }
  bounds.reverse();
  const inner = bounds.slice(1, -1);
  if (!inner.length) return null;
  const values = inner.map((b) => evidence[b]);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const missed = countMissed(evidence, bounds);
  return {
    bounds,
    score: mean - (0.5 * missed) / bounds.length - (0.06 / inner.length) * deviationCost(bounds, pitchAt),
    visible: values.filter((v) => v >= BOUNDARY_VISIBLE).length / values.length,
    even: bounds.slice(1).every((b, i) => {
      const pitch = pitchAt((b + bounds[i]) / 2);
      return Math.abs(b - bounds[i] - pitch) <= WIDTH_TOLERANCE * pitch;
    }),
  };
}

function deviationCost(bounds: number[], pitchAt: (x: number) => number): number {
  let sum = 0;
  for (let i = 1; i < bounds.length; i++) {
    const pitch = pitchAt(bounds[i]);
    sum += ((bounds[i] - bounds[i - 1] - pitch) / (0.08 * pitch)) ** 2;
  }
  return sum;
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

/* ---------- Границы и цвет квадратов ---------- */

function measureSquares(image: RasterImage, band: Band, columns: Columns, split: Split): LegendSquare[] {
  const { bounds } = split;
  const sAt = (column: number): number => columns.start + column * columns.step;
  // У расчётных границ нет зазоров, по которым можно найти края, поэтому квадрат занимает всю ячейку.
  const edges = split.visible > 0 ? squareEdges(columns, bounds) : bounds.slice(1).map((b, i) => [bounds[i], b]);
  const whites = squareWhites(image, band, bounds.map(sAt));
  return edges.map(([a, b], i) => {
    const s0 = sAt(a);
    const s1 = sAt(b);
    const quad: Quad = [
      bandPoint(band, s0, 0),
      bandPoint(band, s1, 0),
      bandPoint(band, s1, 1),
      bandPoint(band, s0, 1),
    ];
    return { quad, measurement: measureSquare(image, quad, whites[i]) };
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
  const settle = (values: number[]): number[] => {
    // У крайних квадратов граница совпадает с краем полоски, поэтому типичный отступ берётся по всем.
    const known = values.filter(Number.isFinite);
    const typical = known.length ? median(known) : 0;
    return values.map((v) => (Number.isFinite(v) && Math.abs(v - typical) <= 0.08 * UNIT ? v : typical));
  };
  const head = settle(heads);
  const tail = settle(tails);
  return head.map((h, i) => [bounds[i] + h, bounds[i + 1] - tail[i]]);
}

/** Какую часть шага занимает типичный квадрат. */
function fillShare(columns: Columns, bounds: number[]): number {
  return median(squareEdges(columns, bounds).map(([a, b], i) => (b - a) / (bounds[i + 1] - bounds[i])));
}

/** Локальный белый квадратов: бумага по бокам, сглаженная вдоль полоски. */
function squareWhites(image: RasterImage, band: Band, bounds: number[]): LinearRgb[] {
  const centers: number[] = [];
  const raw: (LinearRgb | null)[] = [];
  for (let i = 1; i < bounds.length; i++) {
    const width = bounds[i] - bounds[i - 1];
    const s0 = bounds[i - 1] - 0.5 * width;
    const s1 = bounds[i] + 0.5 * width;
    const side = (v0: number, v1: number): LinearRgb | null =>
      paperColor(
        sampleZone(image, [
          bandPoint(band, s0, v0),
          bandPoint(band, s1, v0),
          bandPoint(band, s1, v1),
          bandPoint(band, s0, v1),
        ]),
      );
    centers.push((bounds[i] + bounds[i - 1]) / 2);
    raw.push(combineSides(side(-PAPER_FAR, -PAPER_NEAR), side(1 + PAPER_NEAR, 1 + PAPER_FAR)));
  }
  const valid = raw.map((w) => (w ? 1 : 0));
  if (!valid.some(Boolean)) return raw.map(() => [1, 1, 1]);
  const curves = [0, 1, 2].map((c) => {
    const values = raw.map((w) => (w ? w[c] : 0));
    const level = median(values.filter((_, i) => valid[i]));
    return robustCurve(centers, values, valid, 5 * band.height, 0.01 * level);
  });
  return raw.map((own, i) => {
    const smooth: LinearRgb = [curves[0](centers[i]), curves[1](centers[i]), curves[2](centers[i])];
    return smooth.every((v) => Number.isFinite(v) && v > 0) ? smooth : (own ?? [1, 1, 1]);
  });
}

/** Цвет квадрата: центральная зона без пикселей значка. */
function measureSquare(image: RasterImage, quad: Quad, white: LinearRgb): LegendSquare['measurement'] {
  const m = (1 - SQUARE_ZONE) / 2;
  const zone = subQuad(quad, m, m, 1 - m, 1 - m);
  const labs = normalizedLabs(sampleZone(image, zone), white);
  // Рамка у края квадрата, где значка нет, подсказывает цвет фона.
  const near = 0.1;
  const rim = sampleZone(
    image,
    subQuad(quad, near, near, 1 - near, 1 - near),
    (u, v) => Math.min(u, v, 1 - u, 1 - v) < 0.12,
  );
  const ring = rim.length ? medianLab(normalizedLabs(rim, white)) : null;
  return buildMeasurement(backgroundPixels(labs, ring), white, zone);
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
    const white = combineSides(beside(-PAPER_FAR, -PAPER_NEAR), beside(1 + PAPER_NEAR, 1 + PAPER_FAR)) ?? [1, 1, 1];
    squares.push({ quad: square, measurement: measureSquare(image, square, white) });
  }
  return { squares, confident: false, detectedCount: 0 };
}
