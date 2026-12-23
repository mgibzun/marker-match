/** Измерение цвета зоны с нормировкой по локальному белому (ТЗ 6.1–6.3, 6.5). */
import { deltaE2000, labToSrgb, linearToLab, linearToRgb8, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { distance, inside, quadHomography, sampleLinear } from './geometry.ts';
import { clamp, median, quantile, sortedQuantile } from './stats.ts';
import type { Lab, Measurement, Point, Quad, QualityFlag, RasterImage } from './types.ts';

/* ---------- Пороги флагов качества, подобраны по образцам (см. out/core-report.html) ---------- */

/** Белый с каналом sRGB не ниже этого значения считается пересвеченным. */
export const WHITE_CLIPPED_LEVEL = 250;
/** Бумага с яркостью L* ниже этого значения считается слишком тёмной (примерно sRGB 113). */
export const WHITE_DARK_L = 48;
/** Насыщенность C* бумаги выше этого значения — сильный цветовой оттенок. */
export const WHITE_CAST_CHROMA = 12;
/** Медианный разброс ΔE2000 внутри зоны выше этого значения — неровная зона. */
export const UNEVEN_SPREAD = 3.5;
/**
 * То же для 85-го процентиля: медиана не замечает, что зона задела край образца или блик
 * занял пятую часть зоны, а этот порог замечает.
 */
export const UNEVEN_TAIL = 9;

const UNEVEN_TAIL_SHARE = 0.85;

/* ---------- Прочие параметры ---------- */

/** Доля самых светлых пикселей, по которым оценивается бумага. */
const PAPER_TOP_SHARE = 0.25;
/** Стороны, чьи оценки бумаги отличаются по яркости не сильнее этого отношения, усредняются. */
const PAPER_SIDES_RATIO = 0.85;
/** Доля пикселей, отбрасываемая с каждого края по L. */
const TRIM_SHARE = 0.1;
/** Наибольшее число отсчётов по стороне зоны. */
const MAX_ZONE_SAMPLES = 56;
const MIN_ZONE_SAMPLES = 8;
/** Группы пикселей ближе этого ΔE считаются одним цветом: значка в зоне нет. */
const GLYPH_MIN_CONTRAST = 6;

/** Набор пикселей в линейном RGB: тройки подряд. */
export type Pixels = Float64Array;

/**
 * Пиксели четырёхугольника. Шаг около одного пикселя фото, но не больше MAX_ZONE_SAMPLES по стороне.
 * accept вызывается только для точек внутри фото.
 */
export function sampleZone(image: RasterImage, zone: Quad, accept?: (u: number, v: number) => boolean): Pixels {
  const nu = zoneSteps(distance(zone[0], zone[1]), distance(zone[3], zone[2]));
  const nv = zoneSteps(distance(zone[0], zone[3]), distance(zone[1], zone[2]));
  const h = quadHomography(zone);
  const out = new Float64Array(nu * nv * 3);
  let size = 0;
  for (let j = 0; j < nv; j++) {
    const v = (j + 0.5) / nv;
    for (let i = 0; i < nu; i++) {
      const u = (i + 0.5) / nu;
      const w = h[6] * u + h[7] * v + h[8];
      const x = (h[0] * u + h[1] * v + h[2]) / w;
      const y = (h[3] * u + h[4] * v + h[5]) / w;
      if (!inside(image, x, y) || (accept && !accept(u, v))) continue;
      sampleLinear(image, x, y, out, size);
      size += 3;
    }
  }
  return out.subarray(0, size);
}

function zoneSteps(a: number, b: number): number {
  return clamp(Math.round(Math.max(a, b)), MIN_ZONE_SAMPLES, MAX_ZONE_SAMPLES);
}

/**
 * Цвет бумаги по набору пикселей: поканальная медиана самых светлых 25 %. null — пикселей мало.
 * lightness — мера светлоты, по умолчанию яркость Y.
 */
export function paperColor(
  pixels: Pixels,
  lightness: (r: number, g: number, b: number) => number = luminance,
): LinearRgb | null {
  const n = pixels.length / 3;
  if (n < 8) return null;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = lightness(pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2]);
  const threshold = sortedQuantile(Float64Array.from(y).sort(), 1 - PAPER_TOP_SHARE);
  const channels: number[][] = [[], [], []];
  for (let i = 0; i < n; i++) {
    if (y[i] < threshold) continue;
    for (let c = 0; c < 3; c++) channels[c].push(pixels[i * 3 + c]);
  }
  return [median(channels[0]), median(channels[1]), median(channels[2])];
}

/**
 * Бумага по двум сторонам от объекта. Близкие оценки усредняются: так учитывается наклон освещения.
 * Если одна сторона заметно темнее, на ней тень, рисунок или край листа — берётся светлая.
 */
export function combineSides(a: LinearRgb | null, b: LinearRgb | null): LinearRgb | null {
  if (!a || !b) return a ?? b;
  const ya = luminance(...a);
  const yb = luminance(...b);
  if (Math.min(ya, yb) >= PAPER_SIDES_RATIO * Math.max(ya, yb)) {
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  }
  return ya > yb ? a : b;
}

/** Lab пикселей после поканальной нормировки по белому. */
export function normalizedLabs(pixels: Pixels, white: LinearRgb): Lab[] {
  const kr = 1 / Math.max(white[0], 1e-4);
  const kg = 1 / Math.max(white[1], 1e-4);
  const kb = 1 / Math.max(white[2], 1e-4);
  const labs: Lab[] = [];
  for (let i = 0; i < pixels.length; i += 3) {
    labs.push(linearToLab(pixels[i] * kr, pixels[i + 1] * kg, pixels[i + 2] * kb));
  }
  return labs;
}

/** То же для зоны, у которой белый меняется поперёк: white(v), v — от 0 до 1 от верхней стороны зоны к нижней. */
export function zoneLabs(
  image: RasterImage,
  zone: Quad,
  white: (v: number) => LinearRgb,
  accept: (u: number, v: number) => boolean = () => true,
): Lab[] {
  const rows: number[] = [];
  const pixels = sampleZone(image, zone, (u, v) => {
    if (!accept(u, v)) return false;
    rows.push(v);
    return true;
  });
  return rows.map((v, i) => {
    const [r, g, b] = white(v);
    return linearToLab(pixels[i * 3] / r, pixels[i * 3 + 1] / g, pixels[i * 3 + 2] / b);
  });
}

/** Поканальная медиана после отбрасывания 10 % самых светлых и 10 % самых тёмных пикселей. */
export function robustLab(labs: readonly Lab[]): Lab {
  const sorted = [...labs].sort((p, q) => p[0] - q[0]);
  const cut = Math.floor(sorted.length * TRIM_SHARE);
  return medianLab(sorted.slice(cut, sorted.length - cut));
}

export function medianLab(labs: readonly Lab[]): Lab {
  return [median(labs.map((p) => p[0])), median(labs.map((p) => p[1])), median(labs.map((p) => p[2]))];
}

/** Флаги по цвету бумаги до нормировки. */
export function whiteFlags(white: LinearRgb): QualityFlag[] {
  const flags: QualityFlag[] = [];
  const rgb = linearToRgb8(...white);
  const [l, a, b] = linearToLab(...white);
  if (Math.max(...rgb) >= WHITE_CLIPPED_LEVEL) flags.push('white-clipped');
  if (l < WHITE_DARK_L) flags.push('white-dark');
  if (Math.hypot(a, b) > WHITE_CAST_CHROMA) flags.push('white-cast');
  return flags;
}

/** Собрать измерение из пикселей зоны, уже переведённых в нормированный Lab. */
export function buildMeasurement(
  labs: readonly Lab[],
  white: LinearRgb,
  zone: Quad,
  extraFlags: readonly QualityFlag[] = [],
): Measurement {
  const raw: Lab = labs.length ? robustLab(labs) : [0, 0, 0];
  const lab: Lab = [clamp(raw[0], 0, 100), raw[1], raw[2]];
  const distances = Float64Array.from(labs, (p) => deltaE2000(p, lab)).sort();
  const spread = labs.length ? sortedQuantile(distances, 0.5) : 0;
  const flags = new Set<QualityFlag>([...whiteFlags(white), ...extraFlags]);
  if (!labs.length || spread > UNEVEN_SPREAD || sortedQuantile(distances, UNEVEN_TAIL_SHARE) > UNEVEN_TAIL) {
    flags.add('uneven');
  }
  return { lab, rgb: labToSrgb(lab), white: linearToRgb8(...white), spread, flags: [...flags], zone };
}

/**
 * Отделить фон квадрата от напечатанного значка: две группы по цвету, нужна группа фона.
 * Обычно фон — большая группа. Жирный значок может занять почти половину зоны, поэтому
 * при близких размерах решает цвет рамки ring: у края квадрата значка нет.
 */
export function backgroundPixels(labs: readonly Lab[], ring: Lab | null): Lab[] {
  if (labs.length < 8) return [...labs];
  const byL = [...labs].sort((p, q) => p[0] - q[0]);
  let c0: Lab = byL[Math.floor(byL.length * 0.1)];
  let c1: Lab = byL[Math.floor(byL.length * 0.9)];
  let side = new Uint8Array(labs.length);
  for (let iteration = 0; iteration < 12; iteration++) {
    const next = Uint8Array.from(labs, (p) => (dist2(p, c0) <= dist2(p, c1) ? 0 : 1));
    const g0 = labs.filter((_, i) => next[i] === 0);
    const g1 = labs.filter((_, i) => next[i] === 1);
    const same = next.every((v, i) => v === side[i]) && iteration > 0;
    side = next;
    if (!g0.length || !g1.length) return [...labs];
    c0 = meanLab(g0);
    c1 = meanLab(g1);
    if (same) break;
  }
  const g0 = labs.filter((_, i) => side[i] === 0);
  const g1 = labs.filter((_, i) => side[i] === 1);
  if (Math.sqrt(dist2(medianLab(g0), medianLab(g1))) < GLYPH_MIN_CONTRAST) return [...labs];
  let group = g0.length >= g1.length ? g0 : g1;
  if (ring && Math.max(g0.length, g1.length) < 0.65 * labs.length) {
    group = dist2(medianLab(g0), ring) <= dist2(medianLab(g1), ring) ? g0 : g1;
  }
  return dropMixed(group);
}

/** Убрать пиксели на границе значка: они смешаны из двух цветов и лежат далеко от медианы группы. */
function dropMixed(group: Lab[]): Lab[] {
  let kept = group;
  for (let iteration = 0; iteration < 3; iteration++) {
    const center = medianLab(kept);
    const distances = kept.map((p) => Math.sqrt(dist2(p, center)));
    const limit = Math.max(3, 2.5 * median(distances));
    const next = kept.filter((_, i) => distances[i] <= limit);
    if (next.length === kept.length || next.length < 0.3 * group.length) break;
    kept = next;
  }
  return kept;
}

function dist2(a: Lab, b: Lab): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function meanLab(labs: readonly Lab[]): Lab {
  const sum: Lab = [0, 0, 0];
  for (const p of labs) for (let c = 0; c < 3; c++) sum[c] += p[c] / labs.length;
  return sum;
}

/* ---------- Пипетка ---------- */

/** Внешний радиус поиска бумаги: доля длинной стороны фото и минимум в радиусах пипетки. */
const POINT_PAPER_REACH = 0.16;
const POINT_PAPER_MIN_RADII = 4;
/** Кольцо считается бумагой, если каждый его канал не темнее этой доли самого светлого кольца рядом. */
const POINT_PAPER_ACCEPT = 0.92;
/** И не темнее этой доли самого светлого во всей окрестности: иначе крупное пятно сошло бы за бумагу. */
const POINT_PAPER_FLOOR = 0.7;
const POINT_RINGS = 16;

/**
 * Цвет в круге. Белый ищется в кольцах вокруг: берётся ближайшее кольцо, которое по всем каналам
 * почти такое же светлое, как самое светлое в его окрестности. Поэтому кольцо внутри краски не
 * подходит (даже внутри бледно-жёлтой: у неё темнее синий канал), а яркая ткань за листом не мешает.
 * zone в ответе — квадрат, описанный вокруг круга.
 */
export function measurePoint(image: RasterImage, center: Point, radius: number): Measurement {
  const r = Math.max(1, radius);
  const zone: Quad = [
    { x: center.x - r, y: center.y - r },
    { x: center.x + r, y: center.y - r },
    { x: center.x + r, y: center.y + r },
    { x: center.x - r, y: center.y + r },
  ];
  const pixels = sampleZone(image, zone, (u, v) => Math.hypot(u - 0.5, v - 0.5) <= 0.5);
  const white = paperAround(image, center, r, pixels) ?? paperColor(pixels) ?? [1, 1, 1];
  return buildMeasurement(normalizedLabs(pixels, white), white, zone);
}

function paperAround(image: RasterImage, center: Point, radius: number, spot: Pixels): LinearRgb | null {
  const inner = radius * 1.3;
  const outer = Math.max(radius * POINT_PAPER_MIN_RADII, POINT_PAPER_REACH * Math.max(image.width, image.height));
  const step = Math.max(1, outer / 80);
  const rings: number[][] = Array.from({ length: POINT_RINGS }, () => []);
  const pixel = new Float64Array(3);
  for (let dy = -outer; dy <= outer; dy += step) {
    for (let dx = -outer; dx <= outer; dx += step) {
      const d = Math.hypot(dx, dy);
      if (d < inner || d > outer || !inside(image, center.x + dx, center.y + dy)) continue;
      sampleLinear(image, center.x + dx, center.y + dy, pixel, 0);
      const ring = Math.min(POINT_RINGS - 1, Math.floor(((d - inner) / (outer - inner)) * POINT_RINGS));
      rings[ring].push(pixel[0], pixel[1], pixel[2]);
    }
  }
  // Бумага светлая сразу во всех каналах. По яркости Y бледно-жёлтая краска от неё не отличается.
  const all = Float64Array.from(rings.flat());
  if (all.length < 24) return null;
  const top = [0, 1, 2].map((c) => Math.max(1e-4, quantile(all.filter((_, i) => i % 3 === c), 0.95)));
  const lightness = (cr: number, cg: number, cb: number): number => Math.min(cr / top[0], cg / top[1], cb / top[2]);
  const found = rings.map((ring) => paperColor(Float64Array.from(ring), lightness));
  const spotColor = [0, 1, 2].map((c) => median(spot.filter((_, i) => i % 3 === c)));
  let lightest: LinearRgb | null = null;
  for (let k = 0; k < found.length; k++) {
    const candidate = found[k];
    if (!candidate) continue;
    let best = candidate;
    // Кольцо того же цвета, что и само пятно, — скорее та же краска, а не бумага: ей верим,
    // только если светлее ничего нет во всей окрестности.
    const own = candidate.every((v, c) => Math.abs(v / Math.max(1e-4, spotColor[c]) - 1) < 0.06);
    for (const other of own ? found : found.slice(0, 2 * k + 3)) {
      if (other && lightness(...other) > lightness(...best)) best = other;
    }
    const local = candidate.every((v, c) => v >= POINT_PAPER_ACCEPT * best[c]);
    if (local && lightness(...candidate) >= POINT_PAPER_FLOOR) return candidate;
    if (!lightest || lightness(...best) > lightness(...lightest)) lightest = best;
  }
  return lightest;
}
