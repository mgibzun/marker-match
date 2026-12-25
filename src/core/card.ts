/** Карточка образцов: измерение по сетке и привязка сетки к пятнам краски (ТЗ 6.2, 6.3). */
import { labToSrgb, linearToLab, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { applyHomography, fitHomography, inside, isConvex, midpoint, rectQuad, sampleLinear } from './geometry.ts';
import type { Homography } from './geometry.ts';
import { buildMeasurement, combineSides, hasGlare, isPaperLike, normalizedLabs, paperColor, sampleZone, whiteFlags } from './measure.ts';
import { clamp, median, quantile, smoothScattered, sortedQuantile, tukeyWeights } from './stats.ts';
import { cardTone } from './card-print.ts';
import { applyTone } from './tone.ts';
import type { CardGrid, CardGridRefinement, CardMeasurement, Point, Quad, RasterImage } from './types.ts';

/** Зона измерения в долях шага сетки: ширина и высота. */
export const ZONE_WIDTH = 0.35;
export const ZONE_HEIGHT = 0.25;
/** Полосы бумаги над и под образцом, в долях шага от центра ячейки. */
const PAPER_BAND_INNER = 0.3;
const PAPER_BAND_OUTER = 0.5;
const PAPER_BAND_HALF_WIDTH = 0.5;
/** Радиус сглаживания локального белого в шагах сетки и шум, ниже которого отклонение не выброс. */
const WHITE_SMOOTH_RADIUS = 2.6;
const WHITE_NOISE = 0.01;
/**
 * Чернил в печатном контуре больше — его не закрашивали. На реальных карточках у пустых образцов
 * 1,5–2,6, под самыми бледными красками до 1,15, одинаково при шаге сетки от 42 до 120 пикселей.
 */
const BARE_OUTLINE = 1.3;
/**
 * Такая доля чистой бумаги внутри контура — образец не закрашен, даже если посередине есть разводы:
 * ими бывает след от пробы сухим маркером. У закрашенных образцов бумаги внутри меньше десятой части.
 */
const BARE_SHARE = 0.3;

/** Координаты сетки (столбец, строка) → фото. Для одной строки или столбца шаг берётся квадратным. */
export function gridHomography(grid: CardGrid): Homography | null {
  const { rows, cols } = grid;
  const [tl, tr, br, bl] = grid.corners;
  if (rows > 1 && cols > 1) {
    const w = cols - 1;
    const h = rows - 1;
    return fitHomography(
      [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ],
      [tl, tr, br, bl],
    );
  }
  if (cols > 1) {
    const a = midpoint(tl, bl);
    const b = midpoint(tr, br);
    const dx = (b.x - a.x) / (cols - 1);
    const dy = (b.y - a.y) / (cols - 1);
    return [dx, -dy, a.x, dy, dx, a.y, 0, 0, 1];
  }
  if (rows > 1) {
    const a = midpoint(tl, tr);
    const b = midpoint(bl, br);
    const dx = (b.x - a.x) / (rows - 1);
    const dy = (b.y - a.y) / (rows - 1);
    return [dy, dx, a.x, -dx, dy, a.y, 0, 0, 1];
  }
  return null;
}

/**
 * Измерить карточку. Если над сеткой видна печать карточки, светлота всех образцов приведена к одной
 * шкале (card-print.ts), и tone — применённая поправка. null — печати не видно, цвета как на снимке.
 */
export function measureCard(image: RasterImage, grid: CardGrid): CardMeasurement {
  const measured = measureRaw(image, grid);
  const h = gridHomography(grid);
  const tone = h && cardTone(image, h, grid.rows, grid.cols);
  if (!tone) return measured;
  // Пустой образец — бумага, поправлять в нём нечего.
  const cells = measured.cells.map((cell) => {
    if (cell.flags.includes('unpainted')) return cell;
    const lab = applyTone(tone, cell.lab);
    return { ...cell, lab, rgb: labToSrgb(lab) };
  });
  return { tone, grid, cells };
}

/** То же без поправки тона: цвета, как они вышли на этом снимке. */
export function measureRaw(image: RasterImage, grid: CardGrid): CardMeasurement {
  const { rows, cols } = grid;
  const count = rows * cols;
  const h = gridHomography(grid) ?? fallbackHomography(image, grid);

  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const raw: (LinearRgb | null)[] = [];
  for (let i = 0; i < count; i++) {
    xs[i] = i % cols;
    ys[i] = Math.floor(i / cols);
    raw.push(cellPaper(image, h, xs[i], ys[i]));
  }
  const whites = smoothWhites(raw, xs, ys);

  const cells = whites.map((white, i) => {
    const u = xs[i];
    const v = ys[i];
    const zone = rectQuad(h, u - ZONE_WIDTH / 2, v - ZONE_HEIGHT / 2, u + ZONE_WIDTH / 2, v + ZONE_HEIGHT / 2);
    const own = raw[i];
    // Сглаживание может спрятать местный блик, поэтому пересвет проверяется и до него.
    const clipped = own && whiteFlags(own).includes('white-clipped') ? (['white-clipped'] as const) : [];
    const cell = buildMeasurement(normalizedLabs(sampleZone(image, zone), white), white, zone, clipped);
    // Бледная краска от бумаги почти не отличается, но печатный контур она перекрывает.
    if ((isPaperLike(cell.lab) || bareShare(image, h, u, v, white) > BARE_SHARE) && outlineInk(image, h, u, v, white) > BARE_OUTLINE) cell.flags.push('unpainted');
    else if (hasGlare(image, cell, white)) cell.flags.push('glare');
    return cell;
  });
  return { tone: null, grid, cells };
}

function fallbackHomography(image: RasterImage, grid: CardGrid): Homography {
  const step = Math.max(image.width, image.height) * 0.08;
  const center = midpoint(grid.corners[0], grid.corners[2]);
  return [step, 0, center.x, 0, step, center.y, 0, 0, 1];
}

/** Бумага ячейки: полосы над образцом и под ним. Подпись и краска за контуром темнее и отсекаются. */
function cellPaper(image: RasterImage, h: Homography, u: number, v: number): LinearRgb | null {
  const w = PAPER_BAND_HALF_WIDTH;
  const above = rectQuad(h, u - w, v - PAPER_BAND_OUTER, u + w, v - PAPER_BAND_INNER);
  const below = rectQuad(h, u - w, v + PAPER_BAND_INNER, u + w, v + PAPER_BAND_OUTER);
  return combineSides(paperColor(sampleZone(image, above)), paperColor(sampleZone(image, below)));
}

/** Доля чистой бумаги внутри контура ячейки. */
function bareShare(image: RasterImage, h: Homography, u: number, v: number, white: LinearRgb): number {
  const labs = normalizedLabs(sampleZone(image, rectQuad(h, u - 0.36, v - 0.17, u + 0.36, v + 0.17)), white);
  return labs.filter(isPaperLike).length / Math.max(1, labs.length);
}

/**
 * Сколько чернил видно в печатном контуре ячейки: площадь провала яркости поперёк линии в сотых
 * долях шага сетки, медиана по 36 местам периметра. От размытия линия светлеет, но шире, и площадь
 * не меняется, поэтому мера годится для фото любого размера.
 */
export function outlineInk(image: RasterImage, h: Homography, u: number, v: number, white: LinearRgb): number {
  const paper = luminance(...white);
  const across = (u0: number, v0: number, u1: number, v1: number): number => {
    const pixels = sampleZone(image, rectQuad(h, u0, v0, u1, v1));
    const levels = Array.from({ length: pixels.length / 3 }, (_, i) => luminance(pixels[3 * i], pixels[3 * i + 1], pixels[3 * i + 2]) / paper);
    if (!levels.length) return 0;
    const base = quantile(levels, 0.75);
    const lost = levels.reduce((sum, level) => sum + Math.max(0, base - level), 0) / levels.length;
    return 100 * lost * Math.max(u1 - u0, v1 - v0);
  };
  const found: number[] = [];
  for (let k = -5; k <= 5; k++) {
    const x = u + 0.05 * k;
    found.push(across(x - 0.02, v - 0.33, x + 0.02, v - 0.18), across(x - 0.02, v + 0.18, x + 0.02, v + 0.29));
  }
  for (let k = -3; k <= 3; k++) {
    const y = v + 0.04 * k;
    found.push(across(u - 0.5, y - 0.015, u - 0.38, y + 0.015), across(u + 0.38, y - 0.015, u + 0.5, y + 0.015));
  }
  return median(found);
}

/** Сглаживание белого по соседям. Залитая краской или закрытая ячейка получает белый от соседей. */
export function smoothWhites(raw: readonly (LinearRgb | null)[], xs: Float64Array, ys: Float64Array): LinearRgb[] {
  const channels = [0, 1, 2].map((c) => {
    const values = raw.map((p) => (p ? p[c] : NaN));
    const level = median(values.filter(Number.isFinite));
    return smoothScattered(xs, ys, values, WHITE_SMOOTH_RADIUS, WHITE_NOISE * (level || 1));
  });
  return raw.map((own, i) => {
    const smooth = [channels[0][i], channels[1][i], channels[2][i]];
    return smooth.every((v) => Number.isFinite(v) && v > 0) ? (smooth as LinearRgb) : (own ?? [1, 1, 1]);
  });
}

/* ---------- Привязка сетки ---------- */

/** Отсчётов на шаг сетки в выпрямленной карте краски. */
const RES = 48;
/** Запас карты вокруг сетки в шагах. */
const MARGIN = 1.25;
/** Наибольший сдвиг угла, который ищет перебор, и шаг перебора (в шагах сетки). */
const SEARCH_RANGE = 0.6;
const SEARCH_STEP = 0.1;
/** Прогиб середины сетки относительно билинейной модели: его даёт перспектива. */
const BEND_U = [-0.5, -0.25, 0, 0.25, 0.5];
const BEND_V = [-0.25, 0, 0.25];
/** Цвет ближе PAINT_LOW к бумаге — бумага, дальше PAINT_HIGH — точно краска (ΔE76). */
const PAINT_LOW = 5;
const PAINT_HIGH = 14;
/** Ограничения, при которых привязке можно верить. */
const MIN_CONTRAST = 0.35;
const MIN_INLIER_SHARE = 0.55;
const MAX_RESIDUAL = 0.09;
/** По каждой оси сетки, в шагах. */
const MAX_CORNER_SHIFT = 0.65;
/** В крайней строке и крайнем столбце должна быть видна хотя бы эта доля образцов. */
const MIN_EDGE_SHARE = 0.34;

/** Координаты сетки (столбец, строка) → фото. */
type GridMap = (u: number, v: number) => Point;

interface PaintMap {
  /** Доля краски 0..1, по строкам. Насыщается уже на бледной краске: годится для поиска строк. */
  data: Float64Array;
  /** Отличие от бумаги ΔE76 без насыщения: по нему видны узкие промежутки между столбцами. */
  delta: Float64Array;
  width: number;
  height: number;
  rows: number;
  cols: number;
  toPhoto: GridMap;
}

/**
 * Сдвиги центров относительно карты: четыре угла билинейно плюс прогиб середины (последнее число).
 * Порядок углов как в сетке.
 */
type Shift = readonly [number, number, number, number, number];
const NO_SHIFT: Shift = [0, 0, 0, 0, 0];

/**
 * Уточнить сетку. Сначала перебором ищется сдвиг четырёх углов, при котором образцы ложатся на
 * краску, а промежутки на бумагу; затем по краям каждого пятна строится точная гомография.
 * Если пятна не подтверждают сетку, возвращается исходная и refined: false.
 *
 * Первый проход идёт по билинейной карте, а не по гомографии: независимые ошибки углов дают в
 * гомографии ложную перспективу, и середина сетки уезжает почти на шаг при верных углах.
 */
export function refineCardGrid(image: RasterImage, approx: CardGrid): CardGridRefinement {
  const grid = snapGrid(image, approx);
  return grid ? { grid, refined: true } : { grid: approx, refined: false };
}

/** null — привязка не удалась. */
function snapGrid(image: RasterImage, approx: CardGrid): CardGrid | null {
  const { rows, cols } = approx;
  if (rows < 2 || cols < 2 || !isConvex(approx.corners)) return null;
  const frame = affineFrame(approx);
  if (!frame) return null;

  const coarseMap = paintMap(image, bilinearMap(approx), rows, cols);
  let dv = searchShift(coarseMap, verticalScores(coarseMap, NO_SHIFT), 'v');
  const du = searchShift(coarseMap, horizontalScores(coarseMap, dv), 'u');
  dv = searchShift(coarseMap, verticalScores(coarseMap, du), 'v');
  const coarse = fitBlobs(coarseMap, du, dv, frame);
  if (!coarse) return null;

  const h = gridHomography({ rows, cols, corners: coarse });
  if (!h) return null;
  const fineMap = paintMap(image, (u, v) => applyHomography(h, u, v), rows, cols);
  const corners = fitBlobs(fineMap, NO_SHIFT, NO_SHIFT, frame);
  if (!corners || !isConvex(corners)) return null;
  const moved = corners.some((p, i) => {
    const a = frame.toGrid(p);
    const b = frame.toGrid(approx.corners[i]);
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > MAX_CORNER_SHIFT;
  });
  return moved ? null : { rows, cols, corners };
}

function bilinearMap(grid: CardGrid): GridMap {
  const [tl, tr, br, bl] = grid.corners;
  const w = grid.cols - 1;
  const h = grid.rows - 1;
  return (u, v) => {
    const x = u / w;
    const y = v / h;
    const mix = (a: number, b: number, c: number, d: number): number =>
      (a * (1 - x) + b * x) * (1 - y) + (d * (1 - x) + c * x) * y;
    return { x: mix(tl.x, tr.x, br.x, bl.x), y: mix(tl.y, tr.y, br.y, bl.y) };
  };
}

/** Аффинная система сетки: оси вдоль строк и столбцов, единица — шаг. Перспективы в ней нет. */
interface GridFrame {
  toGrid(p: Point): Point;
  toPhoto(p: Point): Point;
}

function affineFrame(grid: CardGrid): GridFrame | null {
  const [tl, tr, br, bl] = grid.corners;
  const w = 2 * (grid.cols - 1);
  const h = 2 * (grid.rows - 1);
  const ax = (tr.x - tl.x + br.x - bl.x) / w;
  const ay = (tr.y - tl.y + br.y - bl.y) / w;
  const bx = (bl.x - tl.x + br.x - tr.x) / h;
  const by = (bl.y - tl.y + br.y - tr.y) / h;
  const det = ax * by - bx * ay;
  if (!(Math.abs(det) > 1e-6)) return null;
  const x0 = (tl.x + tr.x + br.x + bl.x - (w * ax + h * bx)) / 4;
  const y0 = (tl.y + tr.y + br.y + bl.y - (w * ay + h * by)) / 4;
  return {
    toGrid: (p) => ({
      x: ((p.x - x0) * by - (p.y - y0) * bx) / det,
      y: ((p.y - y0) * ax - (p.x - x0) * ay) / det,
    }),
    toPhoto: (p) => ({ x: x0 + ax * p.x + bx * p.y, y: y0 + ay * p.x + by * p.y }),
  };
}

/** Выпрямленная карта «краска или бумага» с местной оценкой бумаги. */
function paintMap(image: RasterImage, toPhoto: GridMap, rows: number, cols: number): PaintMap {
  const width = Math.round((cols - 1 + 2 * MARGIN) * RES);
  const height = Math.round((rows - 1 + 2 * MARGIN) * RES);
  const pixels = new Float64Array(width * height * 3);
  const known = new Uint8Array(width * height);
  for (let j = 0; j < height; j++) {
    const v = (j + 0.5) / RES - MARGIN;
    for (let i = 0; i < width; i++) {
      const p = toPhoto((i + 0.5) / RES - MARGIN, v);
      const k = j * width + i;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !inside(image, p.x, p.y)) continue;
      sampleLinear(image, p.x, p.y, pixels, k * 3);
      known[k] = 1;
    }
  }

  // Бумага в узлах с шагом в одну ячейку, между узлами — билинейно.
  const nodeCols = cols + 2;
  const nodeRows = rows + 2;
  const nodes: LinearRgb[] = [];
  for (let r = 0; r < nodeRows; r++) {
    for (let c = 0; c < nodeCols; c++) nodes.push(nodePaper(pixels, known, width, height, c - 1, r - 1));
  }
  const data = new Float64Array(width * height);
  const delta = new Float64Array(width * height);
  for (let j = 0; j < height; j++) {
    const y = clamp((j + 0.5) / RES - MARGIN + 1, 0, nodeRows - 1);
    const r0 = Math.min(nodeRows - 2, Math.floor(y));
    const fy = y - r0;
    for (let i = 0; i < width; i++) {
      const k = j * width + i;
      if (!known[k]) continue;
      const x = clamp((i + 0.5) / RES - MARGIN + 1, 0, nodeCols - 1);
      const c0 = Math.min(nodeCols - 2, Math.floor(x));
      const fx = x - c0;
      const n = r0 * nodeCols + c0;
      const paper = (c: number): number =>
        (nodes[n][c] * (1 - fx) + nodes[n + 1][c] * fx) * (1 - fy) +
        (nodes[n + nodeCols][c] * (1 - fx) + nodes[n + nodeCols + 1][c] * fx) * fy;
      const lab = linearToLab(pixels[k * 3] / paper(0), pixels[k * 3 + 1] / paper(1), pixels[k * 3 + 2] / paper(2));
      const d = Math.hypot(Math.min(0, lab[0] - 100), lab[1], lab[2]);
      delta[k] = d;
      data[k] = clamp((d - PAINT_LOW) / (PAINT_HIGH - PAINT_LOW), 0, 1);
    }
  }
  return { data, delta, width, height, rows, cols, toPhoto };
}

function nodePaper(
  pixels: Float64Array,
  known: Uint8Array,
  width: number,
  height: number,
  u: number,
  v: number,
): LinearRgb {
  const reach = 0.75;
  const i0 = clamp(Math.round((u - reach + MARGIN) * RES), 0, width);
  const i1 = clamp(Math.round((u + reach + MARGIN) * RES), 0, width);
  const j0 = clamp(Math.round((v - reach + MARGIN) * RES), 0, height);
  const j1 = clamp(Math.round((v + reach + MARGIN) * RES), 0, height);
  const picked: number[] = [];
  for (let j = j0; j < j1; j += 2) {
    for (let i = i0; i < i1; i += 2) if (known[j * width + i]) picked.push(j * width + i);
  }
  if (picked.length < 8) return [1, 1, 1];
  const y = picked.map((k) => luminance(pixels[k * 3], pixels[k * 3 + 1], pixels[k * 3 + 2]));
  const threshold = sortedQuantile(Float64Array.from(y).sort(), 0.8);
  const top = picked.filter((_, i) => y[i] >= threshold);
  const channel = (c: number): number => Math.max(1e-4, median(top.map((k) => pixels[k * 3 + c])));
  return [channel(0), channel(1), channel(2)];
}

/** Среднее значение карты в прямоугольнике, заданном в координатах сетки. */
function boxMean(
  map: PaintMap,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  values: Float64Array = map.data,
): number {
  const i0 = clamp(Math.round((u0 + MARGIN) * RES), 0, map.width - 1);
  const i1 = clamp(Math.round((u1 + MARGIN) * RES), i0 + 1, map.width);
  const j0 = clamp(Math.round((v0 + MARGIN) * RES), 0, map.height - 1);
  const j1 = clamp(Math.round((v1 + MARGIN) * RES), j0 + 1, map.height);
  let sum = 0;
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) sum += values[j * map.width + i];
  return sum / ((i1 - i0) * (j1 - j0));
}

/** Веса пяти параметров сдвига для ячейки. Прогиб меняется вдоль той оси, по которой идёт сдвиг. */
function shiftWeights(map: PaintMap, axis: 'u' | 'v', c: number, r: number): number[] {
  const x = c / (map.cols - 1);
  const y = r / (map.rows - 1);
  const t = axis === 'u' ? x : y;
  return [(1 - x) * (1 - y), x * (1 - y), x * y, (1 - x) * y, 4 * t * (1 - t)];
}

function shiftAt(map: PaintMap, axis: 'u' | 'v', shift: Shift, c: number, r: number): number {
  return shiftWeights(map, axis, c, r).reduce((sum, w, i) => sum + w * shift[i], 0);
}

/** Оценка совпадения для каждой ячейки при каждом сдвиге с шагом 1/RES в пределах ±1 шага сетки. */
type ScoreTable = Float64Array[];
const TABLE_REACH = RES;

/** По вертикали: внутри образца краска, на середине между строками бумага. */
function verticalScores(map: PaintMap, du: Shift): ScoreTable {
  return cellTable(map, (c, r) => {
    const u = c + shiftAt(map, 'u', du, c, r);
    const profile = lineProfile(r, (t) => boxMean(map, u - 0.3, t, u + 0.3, t + 1 / RES));
    return (o) => {
      const inner = profile(o - 0.18, o + 0.18);
      const outer = (profile(o - 0.56, o - 0.4) + profile(o + 0.4, o + 0.56)) / 2;
      return inner - outer;
    };
  });
}

/** По горизонтали: внутри образца краска, в узком промежутке между столбцами заметно светлее. */
function horizontalScores(map: PaintMap, dv: Shift): ScoreTable {
  return cellTable(map, (c, r) => {
    const v = r + shiftAt(map, 'v', dv, c, r);
    const profile = lineProfile(c, (t) => boxMean(map, t, v - 0.14, t + 1 / RES, v + 0.14, map.delta));
    const gap = (center: number): number => {
      let best = Infinity;
      for (let d = -3; d <= 3; d++) best = Math.min(best, profile(center + (d - 0.5) / RES, center + (d + 0.5) / RES));
      return best;
    };
    return (o) => {
      const inner = profile(o - 0.38, o + 0.38);
      const outer = (gap(o - 0.5) + gap(o + 0.5)) / 2;
      return Math.min(1, inner / PAINT_HIGH) * clamp((inner - outer) / Math.max(inner, 1), -1, 1);
    };
  });
}

/** Профиль вдоль оси вокруг центра ячейки: функция среднего на отрезке через накопленные суммы. */
function lineProfile(center: number, value: (t: number) => number): (a: number, b: number) => number {
  const reach = 1.65;
  const n = Math.round(2 * reach * RES);
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + value(center - reach + i / RES);
  return (a, b) => {
    const i0 = clamp(Math.round((a + reach) * RES), 0, n - 1);
    const i1 = clamp(Math.round((b + reach) * RES), i0 + 1, n);
    return (sums[i1] - sums[i0]) / (i1 - i0);
  };
}

function cellTable(map: PaintMap, make: (c: number, r: number) => (offset: number) => number): ScoreTable {
  const table: ScoreTable = [];
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const score = make(c, r);
      table.push(Float64Array.from({ length: 2 * TABLE_REACH + 1 }, (_, i) => score((i - TABLE_REACH) / RES)));
    }
  }
  return table;
}

/** Перебор сдвигов углов и прогиба по таблице, затем покоординатное уточнение. */
function searchShift(map: PaintMap, table: ScoreTable, axis: 'u' | 'v'): Shift {
  const cells = table.length;
  const w = new Float64Array(cells * 5);
  for (let i = 0; i < cells; i++) w.set(shiftWeights(map, axis, i % map.cols, Math.floor(i / map.cols)), i * 5);
  const last = 2 * TABLE_REACH;
  const evaluate = (a: number, b: number, c: number, d: number, e: number): number => {
    let sum = 0;
    for (let i = 0, k = 0; i < cells; i++, k += 5) {
      const offset = a * w[k] + b * w[k + 1] + c * w[k + 2] + d * w[k + 3] + e * w[k + 4];
      const index = Math.round(offset * RES) + TABLE_REACH;
      sum += table[i][index < 0 ? 0 : index > last ? last : index];
    }
    // Слабое предпочтение малым сдвигам: разрешает ничьи в пользу исходной сетки.
    return sum / cells - 0.02 * (a * a + b * b + c * c + d * d + e * e);
  };
  const levels: number[] = [];
  for (let v = -SEARCH_RANGE; v <= SEARCH_RANGE + 1e-9; v += SEARCH_STEP) levels.push(v);
  let best: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let bestScore = -Infinity;
  for (const e of axis === 'u' ? BEND_U : BEND_V) {
    for (const a of levels) {
      for (const b of levels) {
        for (const c of levels) {
          for (const d of levels) {
            const score = evaluate(a, b, c, d, e);
            if (score > bestScore) {
              bestScore = score;
              best = [a, b, c, d, e];
            }
          }
        }
      }
    }
  }
  for (let step = SEARCH_STEP; step > 0.5 / RES; step /= 2) {
    for (let improved = true; improved; ) {
      improved = false;
      for (let i = 0; i < 5; i++) {
        for (const delta of [-step, step]) {
          const next: [number, number, number, number, number] = [...best];
          next[i] += delta;
          const score = evaluate(...next);
          if (score > bestScore + 1e-9) {
            bestScore = score;
            best = next;
            improved = true;
          }
        }
      }
    }
  }
  return best;
}

/** Края пятна вдоль одной оси; null — край не виден: краска слилась с соседним образцом. */
interface Extent {
  low: number | null;
  high: number | null;
}

/**
 * Центры пятен по их краям и устойчивая гомография через них. Возвращает углы сетки на фото.
 * Гомография строится в аффинной системе frame: её оси совпадают со строками и столбцами, поэтому
 * у краёв по горизонтали и по вертикали могут быть разные веса при любом повороте фото.
 */
function fitBlobs(map: PaintMap, du: Shift, dv: Shift, frame: GridFrame): Quad | null {
  const from: Point[] = [];
  const seed: Point[] = [];
  const present: boolean[] = [];
  const horizontal: Extent[] = [];
  const vertical: Extent[] = [];
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const u = c + shiftAt(map, 'u', du, c, r);
      let v = r + shiftAt(map, 'v', dv, c, r);
      const inner = boxMean(map, u - 0.25, v - 0.12, u + 0.25, v + 0.12);
      const above = boxMean(map, u - 0.3, v - 0.54, u + 0.3, v - 0.42);
      const below = boxMean(map, u - 0.3, v + 0.42, u + 0.3, v + 0.54);
      from.push({ x: c, y: r });
      seed.push({ x: u, y: v });
      present.push(inner - (above + below) / 2 >= MIN_CONTRAST);
      const tall = blobExtent((t) => boxMean(map, u - 0.25, t, u + 0.25, t + 1 / RES, map.delta), v);
      vertical.push(tall);
      if (tall.low !== null && tall.high !== null) v = (tall.low + tall.high) / 2;
      horizontal.push(blobExtent((t) => boxMean(map, t, v - 0.12, t + 1 / RES, v + 0.12, map.delta), u));
    }
  }
  const count = from.length;
  if (present.filter(Boolean).length < MIN_INLIER_SHARE * count) return null;
  // Сдвиг на целый столбец или строку оставил бы крайний ряд на чистой бумаге.
  const edgeShare = (pick: (p: Point) => boolean): number => {
    const seen = present.filter((_, i) => pick(from[i]));
    return seen.filter(Boolean).length / seen.length;
  };
  const weakestEdge = Math.min(
    edgeShare((p) => p.x === 0),
    edgeShare((p) => p.x === map.cols - 1),
    edgeShare((p) => p.y === 0),
    edgeShare((p) => p.y === map.rows - 1),
  );
  if (weakestEdge < MIN_EDGE_SHARE) return null;

  const us = extentCenters(horizontal, present, seed.map((p) => p.x));
  const vs = extentCenters(vertical, present, seed.map((p) => p.y));
  if (!us || !vs) return null;
  const to = from.map((_, i) => frame.toGrid(map.toPhoto(us.center[i], vs.center[i])));
  let weightsU = us.weight;
  let weightsV = vs.weight;
  let model: Homography | null = null;
  let residualU = new Float64Array(count);
  let residualV = new Float64Array(count);
  for (let iteration = 0; iteration < 8; iteration++) {
    const h = fitHomography(from, to, weightsU, weightsV);
    if (!h) return null;
    const fitted = from.map((p) => applyHomography(h, p.x, p.y));
    residualU = Float64Array.from(fitted, (p, i) => to[i].x - p.x);
    residualV = Float64Array.from(fitted, (p, i) => to[i].y - p.y);
    weightsU = tukeyWeights(residualU, us.weight, 0.012);
    weightsV = tukeyWeights(residualV, vs.weight, 0.012);
    model = h;
  }
  if (!model) return null;
  const good = (residual: Float64Array, weight: Float64Array): number =>
    weight.filter((w, i) => w > 0 && Math.abs(residual[i]) <= MAX_RESIDUAL).length;
  if (good(residualU, us.weight) < MIN_INLIER_SHARE * count) return null;
  if (good(residualV, vs.weight) < MIN_INLIER_SHARE * count) return null;
  const [tl, tr, br, bl] = rectQuad(model, 0, 0, map.cols - 1, map.rows - 1).map(frame.toPhoto);
  return [tl, tr, br, bl];
}

/**
 * Середины пятен. Если виден только один край, середина считается через типичный размер пятна.
 * Если не виден ни один, остаётся предсказанная координата с нулевым весом.
 */
function extentCenters(
  extents: Extent[],
  present: boolean[],
  seed: number[],
): { center: Float64Array; weight: Float64Array } | null {
  const sizes: number[] = [];
  extents.forEach((e, i) => {
    if (present[i] && e.low !== null && e.high !== null) sizes.push(e.high - e.low);
  });
  if (sizes.length < 4) return null;
  const half = median(sizes) / 2;
  const center = Float64Array.from(seed);
  const weight = new Float64Array(extents.length);
  extents.forEach(({ low, high }, i) => {
    if (!present[i]) return;
    if (low !== null && high !== null) {
      center[i] = (low + high) / 2;
      weight[i] = 1;
    } else if (low !== null || high !== null) {
      center[i] = low !== null ? low + half : (high as number) - half;
      weight[i] = 0.4;
    }
  });
  return { center, weight };
}

/** Края пятна на прямой через start: место, где отличие от бумаги падает до половины уровня пятна. */
function blobExtent(value: (t: number) => number, start: number): Extent {
  const step = 1 / RES;
  const reach = Math.round(0.62 * RES);
  const core: number[] = [];
  for (let i = -4; i < 4; i++) core.push(value(start + i * step));
  const level = median(core) / 2;
  if (level < PAINT_LOW / 2) return { low: null, high: null };
  const edge = (direction: 1 | -1): number | null => {
    let previous = value(start);
    for (let i = 1; i <= reach; i++) {
      const t = start + direction * i * step;
      const current = value(t);
      if (current < level && previous >= level) {
        const part = (previous - level) / Math.max(1e-6, previous - current);
        return t + step / 2 - direction * step * (1 - part);
      }
      previous = current;
    }
    return null;
  };
  return { low: edge(-1), high: edge(1) };
}
