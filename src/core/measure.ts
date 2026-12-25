/** Измерение цвета зоны с нормировкой по локальному белому (ТЗ 6.1–6.3, 6.5). */
import { deltaE2000, labToSrgb, linearToLab, linearToRgb8, luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { distance, inside, quadHomography, sampleLinear } from './geometry.ts';
import { isGlare } from './glare.ts';
import { clamp, median, quantile, sortedQuantile } from './stats.ts';
import { applyTone } from './tone.ts';
import type { Tone } from './tone.ts';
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

const PAPER: Lab = [100, 0, 0];
/**
 * Цвет ближе этого к бумаге (ΔE2000) от неё не отличить. На реальных карточках пустые образцы
 * отстоят от бумаги на 0,5–1,8, самые бледные краски (259 и 320) — на 3,2 и 3,5.
 */
const PAPER_LIKE = 2.5;

export const isPaperLike = (lab: Lab): boolean => deltaE2000(lab, PAPER) < PAPER_LIKE;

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

/** Виден ли в измеренной зоне блик. */
export function hasGlare(
  image: RasterImage,
  { lab, zone, flags }: Measurement,
  white: LinearRgb,
  accept: (u: number, v: number) => boolean = () => true,
): boolean {
  const places: [number, number][] = [];
  const pixels = sampleZone(image, zone, (u, v) => {
    if (!accept(u, v)) return false;
    places.push([u, v]);
    return true;
  });
  return isGlare(places, pixels, white, Math.hypot(lab[1], lab[2]), flags.includes('uneven'));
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

/* Поиск бумаги лучами: длины в долях луча. */

const RAYS = 72;
/** Длина луча: доля длинной стороны фото и минимум в радиусах пипетки. */
const RAY_REACH = 0.25;
const RAY_MIN_RADII = 6;
/** Та же краска: каналы отличаются от пятна в одно и то же число раз с такой точностью. */
const SAME_PAINT = 0.18;
/** Освещение той же краски может отличаться не больше чем во столько раз — дальше это уже другая краска. */
const LIGHT_RANGE = 4;
/** Свет вдоль луча не изменился, если у края краска светлее или темнее пятна не больше чем во столько раз. */
const SAME_LIGHT = 1.2;
/** Штрих поверх краски короче этого, и луч идёт дальше. */
const RAY_BREAK = 0.08;
/** Контур и размытый край между краской и бумагой. Полоса шире — уже другая краска, и свет за ней неизвестен. */
const RAY_CONTOUR = 0.025;
/** Отрезок за краем, по которому берётся бумага: длиннее нельзя, на нём может начаться граница тени. */
const RAY_PAPER = 0.04;
/** Бумага в глубокой тени не темнее этой доли самой светлой вокруг. */
const SHADED_PAPER = 0.15;
/**
 * Во сколько раз могут отличаться каналы бумаги: относительно самой светлой вокруг или сами по себе.
 * Второе нужно, когда вокруг почти одна жёлтая краска и за образец бумаги сошла она.
 */
const NEUTRAL_PAPER = 1.6;
const NEUTRAL_RAW = 1.3;
/** Краска цветная, если её каналы отличаются сильнее. Нейтральную краску от бумаги отделяет только резкий край. */
const COLORED_PAINT = 1.25;
const COLORED_RAW = 1.5;
/**
 * Бумага светлее краски хотя бы в одном канале во столько раз. В других может быть и темнее, но не
 * сильнее PAPER_LOSS: у ярких жёлтых и оранжевых красок красный канал ярче, чем у бумаги.
 */
const PAPER_GAIN = 1.06;
const PAPER_LOSS = 0.75;
/** Бумагу должны подтвердить столько лучей и такая их доля. */
const MIN_RAYS = 4;
const MIN_RAY_SHARE = 0.12;
/** Граница тени на бумаге: яркость плавно меняется во столько раз, а на соседних точках — не больше чем в SOFT_STEP. */
const SOFT_CHANGE = 1.3;
const SOFT_STEP = 1.25;
const SOFT_REACH = 0.1;
/** Столько лучей должны увидеть границу тени на бумаге, а если большинство вышло на светлую — такая доля. */
const MIN_SOFT_RAYS = 2;
const MIN_SOFT_SHARE = 0.1;
/**
 * Какая доля перепадов идёт от краски вверх, если она в тени. У серой краски спрос строже: её
 * собственные разводы похожи на бумагу, и перепады на них идут вразнобой.
 */
const RISING_SHARE = 0.5;
const RISING_SHARE_GREY = 0.67;
/** Шум тёмных пикселей: добавка к каналам при сравнении отношений. */
const DARK_NOISE = 0.004;
/**
 * Белый сверяется с бумагой, найденной лучами. Точки ярче неё во столько раз — уже другой свет.
 * Если белый хотя бы в одном канале темнее её на столько, это узкий просвет или соседняя краска.
 */
const LIGHT_MARGIN = 1.1;
const LIGHT_FLOOR = 0.85;

/**
 * Цвет в круге с белым из того же света. От пятна во все стороны идут лучи по той же краске до её
 * края. Если краска вдоль луча не посветлела и не потемнела, бумага за краем освещена так же, как
 * пятно, и её яркость — предел для белого. Сам белый ищется в кольцах вокруг среди точек не ярче
 * предела: у края краски оттенок бумаги брать нельзя, его искажает сжатие цвета в JPEG.
 * Если лучи ничего не сказали (пятно на самой бумаге, пёстрый рисунок), предела нет.
 * zone в ответе — квадрат, описанный вокруг круга.
 *
 * Флаг unpainted: пятно не отличить от бумаги. Самую бледную краску пипетка тоже может принять за
 * бумагу. Флаг glare: блик виден внутри круга. В маленьком круге блик часто выглядит ровным цветом,
 * поэтому отсутствие флага ничего не обещает.
 *
 * tone — поправка снимка карточки из measureCard. Без неё цвет, снятый пипеткой с карточки, окажется
 * в другой шкале, чем остальные её образцы.
 */
export function measurePoint(image: RasterImage, center: Point, radius: number, tone: Tone | null = null): Measurement {
  const r = Math.max(1, radius);
  const zone: Quad = [
    { x: center.x - r, y: center.y - r },
    { x: center.x + r, y: center.y - r },
    { x: center.x + r, y: center.y + r },
    { x: center.x - r, y: center.y + r },
  ];
  const inCircle = (u: number, v: number): boolean => Math.hypot(u - 0.5, v - 0.5) <= 0.5;
  const pixels = sampleZone(image, zone, inCircle);
  const white = paperAround(image, center, r, pixels, paperLight(image, center, r, pixels)) ?? paperColor(pixels) ?? [1, 1, 1];
  const measured = buildMeasurement(normalizedLabs(pixels, white), white, zone);
  if (isPaperLike(measured.lab)) measured.flags.push('unpainted');
  else if (hasGlare(image, measured, white, inCircle)) measured.flags.push('glare');
  if (!tone || measured.flags.includes('unpainted')) return measured;
  const lab = applyTone(tone, measured.lab);
  return { ...measured, lab, rgb: labToSrgb(lab) };
}

/** Плавный перепад яркости бумаги вдоль луча. rising — от краски бумага светлеет. */
interface Ramp {
  low: number;
  high: number;
  rising: boolean;
}

interface EdgePaper {
  paper: LinearRgb;
  /** Номер отсчёта, на котором луч вышел из краски. */
  at: number;
  /** Граница тени на бумаге за краем. null — её не видно. */
  ramp: Ramp | null;
}

/** Свет, в котором лежит пятно. */
interface PaperLight {
  /** Бумага сразу за краем краски. Яркость верная, оттенок примерный: его искажает близкая краска. */
  paper: LinearRgb;
  /** На таком расстоянии от пятна бумага точно есть. */
  distance: number;
}

/** Свет, в котором лежит краска под пипеткой. null — подтверждений мало. */
function paperLight(image: RasterImage, center: Point, radius: number, spot: Pixels): PaperLight | null {
  const own = channelMedians(spot);
  const length = Math.max(radius * RAY_MIN_RADII, RAY_REACH * Math.max(image.width, image.height));
  const step = Math.max(1, length / 500);
  const count = Math.floor(length / step);
  const rays = Array.from({ length: RAYS }, (_, k): Pixels => {
    const angle = (2 * Math.PI * k) / RAYS;
    const [dx, dy] = [Math.cos(angle) * step, Math.sin(angle) * step];
    const ray = new Float64Array(3 * count);
    let size = 0;
    for (let i = 1; i <= count && inside(image, center.x + i * dx, center.y + i * dy); i++) {
      sampleLinear(image, center.x + i * dx, center.y + i * dy, ray, size);
      size += 3;
    }
    return ray.subarray(0, size);
  });
  const lightest = lightestColor(rays);
  if (!lightest) return null;
  const found = rays.flatMap((ray) => paperAtEdge(ray, own, lightest, count) ?? []);
  const support = Math.max(MIN_RAYS, Math.ceil(MIN_RAY_SHARE * found.length));
  if (found.length < support) return null;
  const lightness = ({ paper }: EdgePaper): number => Math.min(...paper.map((v, c) => v / lightest[c]));
  const levels = found.map(lightness).sort((a, b) => b - a);
  const alike = (level: number): number => levels.filter((v) => v <= level && v >= POINT_PAPER_ACCEPT * level).length;
  // Обычно свет у всех этих мест один: самое светлое — бумага, а темнее — соседняя серая краска.
  // Но граница тени может идти вдоль края краски. Если от краски бумага плавно светлеет, пятно
  // лежит в тени, и его бумага — тёмная, к которой ведут эти перепады.
  const light = levels[support - 1];
  const common = levels.reduce((best, v) => (alike(v) > alike(best) ? v : best));
  const darker = levels.filter((v) => v < light / SOFT_CHANGE);
  const dark = darker.length ? darker.reduce((best, v) => (alike(v) > alike(best) ? v : best)) : light;
  const enough = common === dark ? MIN_SOFT_RAYS : Math.max(MIN_SOFT_RAYS, MIN_SOFT_SHARE * found.length);
  const ramps = found.flatMap((item) => item.ramp ?? []);
  const rising = ramps.filter((ramp) => ramp.rising);
  const oneWay = rising.length > (isColored(own, lightest) ? RISING_SHARE : RISING_SHARE_GREY) * ramps.length;
  const shaded = dark < light && alike(dark) >= MIN_RAYS && rising.length >= enough && oneWay && isLinked(rising, dark, light);
  const level = shaded ? dark : light;
  const paper = found
    .filter((item) => lightness(item) >= POINT_PAPER_ACCEPT * level && (!shaded || lightness(item) <= level))
    .sort((a, b) => a.at - b.at);
  // Ближняя половина: чем дальше бумага, тем сильнее отличается свет.
  const near = paper.slice(0, Math.max(support, Math.ceil(paper.length / 2)));
  return { paper: channelMedians(Float64Array.from(near.flatMap((item) => item.paper))), distance: near[near.length - 1].at * step };
}

/**
 * Самая светлая бумага вокруг — образец её оттенка. Каналы берутся у одних и тех же точек:
 * раздельные максимумы смешали бы жёлтую краску на свету с голубоватой бумагой в тени.
 */
function lightestColor(rays: Pixels[]): LinearRgb | null {
  // Для порогов хватает каждого четвёртого отсчёта, а сортировка — самое долгое место пипетки.
  const all = Float64Array.from(rays.flatMap((ray) => Array.from(ray.filter((_, i) => Math.floor(i / 3) % 4 === 0))));
  const size = all.length;
  if (size < 24) return null;
  const top = [0, 1, 2].map((c) => Math.max(1e-4, quantile(all.filter((_, i) => i % 3 === c), 0.98)));
  const lightness = Float64Array.from({ length: size / 3 }, (_, i) => Math.min(all[3 * i] / top[0], all[3 * i + 1] / top[1], all[3 * i + 2] / top[2]));
  const limit = quantile(lightness, 0.97);
  return channelMedians(all.filter((_, i) => lightness[Math.floor(i / 3)] >= limit)).map((v) => Math.max(v, 1e-4)) as LinearRgb;
}

/** Пройти луч до края краски own. null — луч вышел на другую краску, сменил освещение или не дошёл до края. */
function paperAtEdge(ray: Pixels, own: LinearRgb, lightest: LinearRgb, full: number): EdgePaper | null {
  const n = ray.length / 3;
  const relative = (i: number): number[] => lightest.map((v, c) => ray[3 * i + c] / v);
  const lightness = Float64Array.from({ length: n }, (_, i) => Math.min(...relative(i)));
  const colored = isColored(own, lightest);
  const isPaper = (i: number): boolean => {
    if (i >= n || lightness[i] < SHADED_PAPER) return false;
    const raw = [ray[3 * i], ray[3 * i + 1], ray[3 * i + 2]];
    const gains = own.map((v, c) => raw[c] / Math.max(v, 1e-4));
    return Math.min(...gains) > PAPER_LOSS && Math.max(...gains) > PAPER_GAIN && (spread(relative(i)) < NEUTRAL_PAPER || spread(raw) < NEUTRAL_RAW);
  };
  /** Во сколько раз точка светлее пятна, если это та же краска, иначе 0. */
  const scale = (i: number): number => {
    const ratios = own.map((v, c) => (ray[3 * i + c] + DARK_NOISE) / (v + DARK_NOISE));
    const mean = (ratios[0] + ratios[1] + ratios[2]) / 3;
    return mean < LIGHT_RANGE && mean > 1 / LIGHT_RANGE && ratios.every((v) => Math.abs(v / mean - 1) < SAME_PAINT) ? mean : 0;
  };
  const contour = Math.max(6, Math.round(RAY_CONTOUR * full));
  const reach = Math.max(8, Math.round(RAY_PAPER * full));
  /** Край краски резкий, а граница тени на ней размыта: почти весь перепад умещается в несколько точек. */
  const isSharp = (i: number): boolean => {
    const [before, after] = [lightness[Math.max(0, i - 4)], lightness[Math.min(n - 1, i + 3)]];
    const [far, plateau] = [lightness[Math.max(0, i - contour)], lightness[Math.min(n - 1, i + contour)]];
    return after - before > 0.7 * (plateau - Math.min(far, before)) && after > 1.05 * before;
  };
  const trail: number[] = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    const same = scale(i);
    if (same > 0 && (colored || !isPaper(i) || !(isSharp(i) || i - last > 2))) {
      trail.push(same);
      last = i;
      continue;
    }
    if (i - last > RAY_BREAK * full) return null;
    if (!isPaper(i) || !isPaper(i + 1) || !isPaper(i + 2)) continue;
    // Последний кусок краски без самых крайних точек: там она размыта с соседом.
    const tail = trail.slice(-14, -2);
    if (i - last > contour || tail.length < 3) return null;
    const change = median(tail);
    if (change > SAME_LIGHT || change < 1 / SAME_LIGHT) return null;
    let end = i;
    while (end < i + SOFT_REACH * full && isPaper(end)) end++;
    // Первые точки ещё размыты с краской, а дальше может начаться граница тени: берётся первое ровное место.
    let from = i;
    while (from + 3 < Math.min(end, i + reach) && lightness[from + 3] > 1.05 * lightness[from]) from++;
    const beyond = Array.from({ length: Math.min(end, from + reach) - from }, (_, k) => from + k);
    const best = quantile(beyond.map((k) => lightness[k]), 0.85);
    const plateau = beyond.filter((k) => lightness[k] >= POINT_PAPER_ACCEPT * best);
    return { paper: [0, 1, 2].map((c) => median(plateau.map((k) => ray[3 * k + c]))) as LinearRgb, at: i, ramp: findRamp(lightness.subarray(i + 3, end - 3)) };
  }
  return null;
}

/** Плавный перепад яркости на отрезке. Резкий не годится: это контур или край другой краски. */
function findRamp(lightness: Float64Array): Ramp | null {
  const smooth = Array.from(lightness.subarray(1, -1), (v, k) => (lightness[k] + v + lightness[k + 2]) / 3);
  let widest: Ramp | null = null;
  let start = 0;
  for (let k = 0; k < smooth.length; k++) {
    if (spread([smooth[k], smooth[Math.max(start, k - 2)]]) > SOFT_STEP) start = k;
    const part = smooth.slice(start, k + 1);
    const [low, high] = [Math.min(...part), Math.max(...part)];
    if (high / low > Math.max(SOFT_CHANGE, widest ? widest.high / widest.low : 0)) widest = { low, high, rising: part.indexOf(low) < part.indexOf(high) };
  }
  return widest;
}

/** Ведут ли плавные перепады, вместе взятые, от тёмной бумаги до светлой. */
function isLinked(ramps: Ramp[], dark: number, light: number): boolean {
  let reached = SOFT_CHANGE * dark;
  for (const { low, high } of ramps.sort((a, b) => a.low - b.low)) if (low <= reached) reached = Math.max(reached, high);
  return reached > 0.9 * light;
}

const isColored = (paint: LinearRgb, paper: LinearRgb): boolean =>
  spread(paint.map((v, c) => v / paper[c])) > COLORED_PAINT || spread(paint) > COLORED_RAW;

/** Во сколько раз самый большой канал больше самого маленького. */
const spread = (channels: number[]): number => Math.max(...channels) / Math.max(1e-6, Math.min(...channels));

const channelMedians = (pixels: Pixels): LinearRgb =>
  [0, 1, 2].map((c) => median(pixels.filter((_, i) => i % 3 === c))) as LinearRgb;

/**
 * Бумага в кольцах вокруг: берётся ближайшее кольцо, которое по всем каналам почти такое же светлое,
 * как самое светлое в его окрестности. Поэтому кольцо внутри краски не подходит (даже внутри
 * бледно-жёлтой: у неё темнее синий канал), а яркая ткань за листом не мешает.
 */
function paperAround(image: RasterImage, center: Point, radius: number, spot: Pixels, light: PaperLight | null): LinearRgb | null {
  const inner = radius * 1.3;
  const outer = Math.max(radius * POINT_PAPER_MIN_RADII, POINT_PAPER_REACH * Math.max(image.width, image.height), 1.2 * (light?.distance ?? 0));
  const expected = light && luminance(...light.paper);
  const step = Math.max(1, outer / 80);
  const rings: number[][] = Array.from({ length: POINT_RINGS }, () => []);
  const pixel = new Float64Array(3);
  for (let dy = -outer; dy <= outer; dy += step) {
    for (let dx = -outer; dx <= outer; dx += step) {
      const d = Math.hypot(dx, dy);
      if (d < inner || d > outer || !inside(image, center.x + dx, center.y + dy)) continue;
      sampleLinear(image, center.x + dx, center.y + dy, pixel, 0);
      if (luminance(pixel[0], pixel[1], pixel[2]) > LIGHT_MARGIN * (expected ?? Infinity)) continue;
      const ring = Math.min(POINT_RINGS - 1, Math.floor(((d - inner) / (outer - inner)) * POINT_RINGS));
      rings[ring].push(pixel[0], pixel[1], pixel[2]);
    }
  }
  // Бумага светлая сразу во всех каналах. По яркости Y бледно-жёлтая краска от неё не отличается.
  const all = Float64Array.from(rings.flat());
  if (all.length < 24) return light?.paper ?? null;
  const top = [0, 1, 2].map((c) => Math.max(1e-4, quantile(all.filter((_, i) => i % 3 === c), 0.95)));
  const lightness = (cr: number, cg: number, cb: number): number => Math.min(cr / top[0], cg / top[1], cb / top[2]);
  const found = rings.map((ring) => paperColor(Float64Array.from(ring), lightness));
  const spotColor = channelMedians(spot);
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
    if (local && lightness(...candidate) >= POINT_PAPER_FLOOR) {
      const agrees = !light || candidate.every((v, c) => v >= LIGHT_FLOOR * light.paper[c]);
      if (agrees) return candidate;
    }
    if (!lightest || lightness(...best) > lightness(...lightest)) lightest = best;
  }
  return light?.paper ?? lightest;
}
