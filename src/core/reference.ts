/** Разбор цветного образца страницы: какой цвет полоски где на картинке (ТЗ FR-36, FR-37). */
import { fromLinear, labToSrgb, linearToLab } from './color.ts';
import { detectLegend } from './legend.ts';
import { flattenPicture } from './picture.ts';
import type { FlatPicture } from './picture.ts';
import { clamp } from './stats.ts';
import type { Lab, LegendDetection, Quad, RasterImage, ReferenceAnalysis, ReferenceLayout } from './types.ts';

export const PAPER_CLASS = 255;
const DEFAULT_SIDE = 600;
const PAPER_LAB: Lab = [100, 0, 0];

export function analyzeReference(image: RasterImage, layout: ReferenceLayout, maxSide = DEFAULT_SIDE): ReferenceAnalysis {
  const found = detectLegend(image, layout.strip);
  const flat = flattenPicture(image, layout.picture, stripOf(found), Math.max(16, Math.round(maxSide)));
  const labs = smoothFills(toLabs(flat), flat.width, flat.height);
  const inks = findInks(labs, flat, found.squares.map(({ measurement }) => measurement.lab));
  const classes = classify(labs, flat.width, flat.height, inks);
  const legend = correctLegend(found, inks);
  const count = legend.squares.length;
  return { legend, picture: toRaster(flat), classes, ...measureLayout(classes, flat.width, flat.height, count), confident: legend.confident && flat.framed && inks.far < MAX_FAR };
}

/**
 * Цвета полоски, уточнённые по картинке. На странице-образце сами квадраты отстоят от той же полоски,
 * снятой крупно, на 9,7 ΔE (медиана), а заливки картинки — на 3,5.
 */
function correctLegend(legend: LegendDetection, { centers }: Inks): LegendDetection {
  const squares = legend.squares.map(({ quad, measurement }, k) => {
    const [l, a, b] = centers[k].lab;
    const lab: Lab = [clamp(l, 0, 100), a, b];
    return { quad, measurement: { ...measurement, lab, rgb: labToSrgb(lab) } };
  });
  return { ...legend, squares };
}

function stripOf({ squares }: LegendDetection): Quad | null {
  if (!squares.length) return null;
  const [first, last] = [squares[0].quad, squares[squares.length - 1].quad];
  return [first[0], last[1], last[2], first[3]];
}

/** Lab пикселей подряд, тройками. */
function toLabs({ width, height, pixels }: FlatPicture): Float32Array {
  const labs = new Float32Array(3 * width * height);
  for (let i = 0; i < labs.length; i += 3) labs.set(linearToLab(pixels[i], pixels[i + 1], pixels[i + 2]), i);
  return labs;
}

function toRaster({ width, height, pixels }: FlatPicture): RasterImage {
  const data = new Uint8ClampedArray(4 * width * height).fill(255);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) data[4 * i + c] = fromLinear(clamp(pixels[3 * i + c], 0, 1));
  return { width, height, data };
}

/* ---------- Расстояние до цвета ---------- */

/** Во сколько раз глаз терпимее к насыщенности и оттенку у ярких цветов: упрощённая CIEDE94, пиксели сравниваются с каждым классом. */
interface Center {
  lab: Lab;
  /** Направление насыщенности на плоскости ab и веса вдоль и поперёк него. */
  dir: [number, number];
  along: number;
  across: number;
}

function centerOf(lab: Lab): Center {
  const chroma = Math.hypot(lab[1], lab[2]);
  return {
    lab,
    dir: chroma > 1e-6 ? [lab[1] / chroma, lab[2] / chroma] : [1, 0],
    along: 1 / (1 + 0.045 * chroma),
    across: 1 / (1 + 0.015 * chroma),
  };
}

function distanceTo({ lab, dir, along, across }: Center, l: number, a: number, b: number): number {
  const [da, db] = [a - lab[1], b - lab[2]];
  const x = (da * dir[0] + db * dir[1]) * along;
  const y = (db * dir[0] - da * dir[1]) * across;
  return Math.sqrt((l - lab[0]) ** 2 + x * x + y * y);
}

/* ---------- Цвета полоски на самой картинке ---------- */

/** Пиксель дальше этого от любого цвета не относится уверенно ни к одному. */
const FAR = 16;
/** Доля таких пикселей внутри заливок, при которой разбор сомнителен. */
const MAX_FAR = 0.15;
/** Сдвиги светлоты у тёмных, средних и светлых цветов, которые перебираются, и сдвиг по оси «синий — жёлтый». */
const KNOTS = [8, 38, 80];
const DARK_LIFT = [0, 5, 10, 15, 20];
const MIDDLE_LIFT = [-4, 0, 4, 8];
const LIGHT_LIFT = [-4, 0, 4, 8];
const YELLOW_SHIFT = [-4, 0, 4, 8];

interface Bin {
  lab: Lab;
  weight: number;
}

/** Цвета классов на картинке. Последний класс — бумага. */
interface Inks {
  centers: Center[];
  /** Оттенки заливок и класс, которому принадлежит их облако: одна краска под разным светом — не точка. */
  tints: { lab: Lab; owner: number }[];
  /** Доля заливок, далёких от любого цвета полоски. */
  far: number;
}

/**
 * Квадраты полоски мелкие, и телефон усиливает в них контраст: на образце, снятом целиком, чёрный
 * квадрат темнее чёрных волос на картинке на 15–19 L. Поэтому сначала подбирается общая поправка
 * тона, а затем каждое облако цвета на картинке целиком отходит к ближайшему квадрату.
 */
function findInks(labs: Float32Array, { width, height }: { width: number; height: number }, legend: readonly Lab[]): Inks {
  const bins = flatColors(labs, width, height);
  const total = bins.reduce((sum, { weight }) => sum + weight, 0) || 1;
  const centers = [...matchTone(bins, total, legend), PAPER_LAB].map(centerOf);
  const tints: Inks['tints'] = [];
  const largest = new Float64Array(centers.length);
  let far = 0;
  const refined = [...centers];
  const clouds = colorClouds(bins).map(({ peak, bins: cloud }) => {
    const { index, distance } = settleTie(centers, peak, labs);
    return { peak, cloud, weight: cloud.reduce((sum, bin) => sum + bin.weight, 0), index: distance < FAR ? index : -1 };
  });
  shareOut(clouds.filter(({ weight, index }) => index >= 0 && index < legend.length && weight > LARGE_CLOUD * total), legend, centers);
  for (const { peak, cloud, weight, index } of clouds) {
    if (index < 0) {
      far += weight;
      continue;
    }
    for (const { lab } of cloud) tints.push({ lab, owner: index });
    // Бумага известна точно, а у мелкого облака цвет ненадёжен.
    if (index === legend.length || weight < 0.001 * total || weight < largest[index]) continue;
    largest[index] = weight;
    refined[index] = centerOf(peak);
  }
  return { centers: refined, tints, far: far / total };
}

/** Облако такой доли заливок — заметный участок рисунка. */
const LARGE_CLOUD = 0.004;
/** Два облака точно разного цвета, если их вершины дальше друг от друга. */
const DISTINCT = 6;
/** Насколько дальше может быть свободный квадрат, чем занятый, чтобы облако отошло к нему. */
const SHARE_COST = 6;

/**
 * Два больших облака разного цвета не могут относиться к одному квадрату, если рядом есть похожий
 * квадрат без единого облака: на странице нужны все. Дальнее облако отходит к нему, когда отличается
 * от ближнего в ту же сторону, что и сами квадраты друг от друга.
 */
function shareOut(clouds: { peak: Lab; weight: number; index: number }[], legend: readonly Lab[], centers: readonly Center[]): void {
  const reach = (k: number, [l, a, b]: Lab): number => distanceTo(centers[k], l, a, b);
  for (const cloud of [...clouds].sort((a, b) => b.weight - a.weight)) {
    const own = cloud.index;
    const rival = clouds.find((other) => other !== cloud && other.index === own && reach(own, other.peak) < reach(own, cloud.peak) && gapOf(other.peak, cloud.peak) > DISTINCT);
    if (!rival) continue;
    let [best, least] = [-1, reach(own, cloud.peak) + SHARE_COST];
    for (let k = 0; k < legend.length; k++) {
      if (clouds.some(({ index }) => index === k) || !sameWay(rival.peak, cloud.peak, legend[own], legend[k])) continue;
      const distance = reach(k, cloud.peak);
      if (distance < least) [best, least] = [k, distance];
    }
    if (best >= 0) cloud.index = best;
  }
}

const gapOf = (p: Lab, q: Lab): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Отличаются ли цвета двух пар в одну сторону: угол между разностями меньше 60°. */
function sameWay(p: Lab, q: Lab, from: Lab, to: Lab): boolean {
  const dot = [0, 1, 2].reduce((sum, c) => sum + (q[c] - p[c]) * (to[c] - from[c]), 0);
  return dot > 0.5 * gapOf(p, q) * gapOf(from, to);
}

/** Два цвета полоски подходят облаку почти одинаково, если разница расстояний меньше этой. */
const TIE = 1.5;

/**
 * Ближайший класс для облака цвета. В спорном случае помогает то, что на странице нужен каждый
 * квадрат полоски: облако достаётся тому из двух, для кого других пикселей на картинке нет.
 */
function settleTie(centers: readonly Center[], peak: Lab, labs: Float32Array): { index: number; distance: number } {
  const first = nearest(centers, peak);
  const second = nearest(centers.map((center, k) => (k === first.index ? centerOf([-999, 0, 0]) : center)), peak);
  if (second.distance - first.distance > TIE || Math.max(first.index, second.index) === centers.length - 1) return first;
  const cloud = centerOf(peak);
  const elsewhere = [0, 0];
  for (let i = 0; i < labs.length; i += 6) {
    const [l, a, b] = [labs[i], labs[i + 1], labs[i + 2]];
    if (distanceTo(cloud, l, a, b) < TIE) continue;
    const { index, distance } = nearest(centers, [l, a, b]);
    if (distance > 0.5 * FAR) continue;
    if (index === first.index) elsewhere[0]++;
    else if (index === second.index) elsewhere[1]++;
  }
  return elsewhere[0] > 2 * elsewhere[1] ? second : first;
}

/** Перебор поправок: побеждает та, с которой заливки картинки ближе всего к цветам полоски. */
function matchTone(bins: readonly Bin[], total: number, legend: readonly Lab[]): Lab[] {
  let best = { cost: Infinity, labs: [...legend] };
  for (const dark of DARK_LIFT) {
    for (const middle of MIDDLE_LIFT) {
      for (const light of LIGHT_LIFT) {
        for (const yellow of YELLOW_SHIFT) {
          const labs = legend.map((lab) => shiftTone(lab, [dark, middle, light], yellow));
          const centers = [...labs, PAPER_LAB].map(centerOf);
          let cost = 0;
          for (const { lab, weight } of bins) cost += weight * Math.min(FAR, nearest(centers, lab).distance);
          // Лишняя поправка тоже чего-то стоит: без причины квадратам верим.
          cost = cost / total + 0.02 * (Math.abs(dark) + Math.abs(middle) + Math.abs(light) + Math.abs(yellow));
          if (cost < best.cost) best = { cost, labs };
        }
      }
    }
  }
  return best.labs;
}

/** Ширина облака одного цвета по светлоте и по оси насыщенности и оттенка. */
const CLOUD_L = 3.5;
const CLOUD_AB = 2;

/** Облака цвета: каждая ячейка поднимается к ближайшей вершине плотности (mean shift). */
function colorClouds(bins: readonly Bin[]): { peak: Lab; bins: Bin[] }[] {
  const clouds: { peak: Lab; bins: Bin[] }[] = [];
  for (const bin of [...bins].sort((a, b) => b.weight - a.weight)) {
    let peak = bin.lab;
    const spread = CLOUD_AB * (1 + 0.015 * Math.hypot(peak[1], peak[2]));
    for (let round = 0; round < 30; round++) {
      const sum = [0, 0, 0, 0];
      for (const { lab, weight } of bins) {
        const gap = ((lab[0] - peak[0]) / CLOUD_L) ** 2 + ((lab[1] - peak[1]) ** 2 + (lab[2] - peak[2]) ** 2) / spread ** 2;
        if (gap > 18) continue;
        const w = weight * Math.exp(-gap / 2);
        for (let c = 0; c < 3; c++) sum[c] += w * lab[c];
        sum[3] += w;
      }
      const next: Lab = [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]];
      const move = Math.hypot(next[0] - peak[0], next[1] - peak[1], next[2] - peak[2]);
      peak = next;
      if (move < 0.05) break;
    }
    const known = clouds.find((cloud) => Math.hypot(cloud.peak[0] - peak[0], cloud.peak[1] - peak[1], cloud.peak[2] - peak[2]) < 2);
    if (known) known.bins.push(bin);
    else clouds.push({ peak, bins: [bin] });
  }
  return clouds;
}

function shiftTone([l, a, b]: Lab, lift: readonly number[], yellow: number): Lab {
  const k = l < KNOTS[1] ? 0 : 1;
  const t = clamp((l - KNOTS[k]) / (KNOTS[k + 1] - KNOTS[k]), 0, 1);
  return [l + lift[k] + t * (lift[k + 1] - lift[k]), a, b + yellow];
}

function nearest(centers: readonly Center[], [l, a, b]: Lab): { index: number; distance: number } {
  let [index, distance] = [0, Infinity];
  for (let k = 0; k < centers.length; k++) {
    const d = distanceTo(centers[k], l, a, b);
    if (d < distance) [index, distance] = [k, d];
  }
  return { index, distance };
}

/** Цвета заливок, собранные в ячейки Lab: пиксели с ровной окрестностью, без контуров и переходов. */
function flatColors(labs: Float32Array, width: number, height: number): Bin[] {
  const cells = new Map<number, [number, number, number, number]>();
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = 3 * (y * width + x);
      if (contrastAround(labs, i, width) > 9) continue;
      const key = (Math.round(labs[i] / 3) << 16) | ((Math.round(labs[i + 1] / 4) + 64) << 8) | (Math.round(labs[i + 2] / 4) + 64);
      const cell = cells.get(key) ?? cells.set(key, [0, 0, 0, 0]).get(key)!;
      cell[0] += labs[i];
      cell[1] += labs[i + 1];
      cell[2] += labs[i + 2];
      cell[3]++;
    }
  }
  return [...cells.values()].filter((cell) => cell[3] > 2).map(([l, a, b, n]) => ({ lab: [l / n, a / n, b / n], weight: n }));
}

/** Наибольшая разница с соседями через пиксель по четырём сторонам. */
function contrastAround(labs: Float32Array, i: number, width: number): number {
  let most = 0;
  for (const step of [6, -6, 6 * width, -6 * width]) {
    most = Math.max(most, Math.hypot(labs[i] - labs[i + step], labs[i + 1] - labs[i + step + 1], labs[i + 2] - labs[i + step + 2]));
  }
  return most;
}

/* ---------- Карта классов ---------- */

/** Сглаживание заливок: соседи, отличающиеся сильнее, — уже другой цвет. Единицы Lab. */
const SAME_FILL = 8;
const SMOOTH_ROUNDS = 2;

/** Убрать растр и зернистость бумаги, не размывая границ (двусторонний фильтр 5×5). */
function smoothFills(labs: Float32Array, width: number, height: number): Float32Array {
  let now = labs;
  // Таблица экспоненты: фильтр считает её 25 раз на пиксель.
  const falloff = Float32Array.from({ length: 1024 }, (_, i) => Math.exp(-i / 64));
  for (let round = 0; round < SMOOTH_ROUNDS; round++) {
    const next = new Float32Array(now.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 3 * (y * width + x);
        const [l, a, b] = [now[i], now[i + 1], now[i + 2]];
        let [sl, sa, sb, sum] = [0, 0, 0, 0];
        for (let dy = Math.max(-2, -y); dy <= Math.min(2, height - 1 - y); dy++) {
          for (let dx = Math.max(-2, -x); dx <= Math.min(2, width - 1 - x); dx++) {
            const j = i + 3 * (dy * width + dx);
            const gap = (now[j] - l) ** 2 + (now[j + 1] - a) ** 2 + (now[j + 2] - b) ** 2;
            const w = falloff[Math.min(1023, Math.floor((64 * gap) / (SAME_FILL * SAME_FILL) + 6 * (dx * dx + dy * dy)))];
            sl += w * now[j];
            sa += w * now[j + 1];
            sb += w * now[j + 2];
            sum += w;
          }
        }
        next[i] = sl / sum;
        next[i + 1] = sa / sum;
        next[i + 2] = sb / sum;
      }
    }
    now = next;
  }
  return now;
}

/** Цена разных классов у соседей с одинаковым цветом, единицы ΔE. */
const DISAGREE = 2.5;
const AGREE_ROUNDS = 6;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

/** Пиксель из облака одного класса уходит к другому, только если тот ближе хотя бы на столько. */
const LEAVE_CLOUD = 3;
/** Оттенок пикселя совпадает с оттенком заливки. */
const SAME_TINT = 5;

/** Расстояния от цвета до каждого класса с поправкой на облако, которому он принадлежит. */
function costsOf({ centers, tints }: Inks, l: number, a: number, b: number): Float32Array {
  let [owner, gap] = [-1, SAME_TINT];
  for (const { lab, owner: k } of tints) {
    const d = Math.hypot(l - lab[0], a - lab[1], b - lab[2]);
    if (d < gap) [owner, gap] = [k, d];
  }
  return Float32Array.from(centers, (center, k) => distanceTo(center, l, a, b) + (owner >= 0 && k !== owner ? LEAVE_CLOUD : 0));
}

function classify(labs: Float32Array, width: number, height: number, inks: Inks): Uint8Array {
  const { centers } = inks;
  const count = centers.length;
  const total = width * height;
  const cost = new Float32Array(total * count);
  let classes = new Uint8Array(total);
  // Цвета повторяются, поэтому расстояния считаются один раз на ячейку Lab.
  const known = new Map<number, Float32Array>();
  for (let i = 0; i < total; i++) {
    const [l, a, b] = [Math.round(labs[3 * i]), Math.round(labs[3 * i + 1]), Math.round(labs[3 * i + 2])];
    const key = (l << 16) | ((a + 128) << 8) | (b + 128);
    let costs = known.get(key);
    if (!costs) {
      costs = costsOf(inks, l, a, b);
      known.set(key, costs);
    }
    cost.set(costs, i * count);
    let best = 0;
    for (let k = 1; k < count; k++) if (costs[k] < costs[best]) best = k;
    classes[i] = best;
  }
  classes = agree(classes, cost, labs, width, height, count);
  splitMixed(classes, labs, width, height, centers);
  dropSpecks(classes, cost, width, count);
  return classes.map((k) => (k === count - 1 ? PAPER_CLASS : k));
}

/** Соседние пиксели одного цвета должны быть одного класса: крапинки между похожими цветами исчезают. */
function agree(classes: Uint8Array, cost: Float32Array, labs: Float32Array, width: number, height: number, count: number): Uint8Array {
  // Насколько соседи одного цвета: 1 — одинаковые, 0 — между ними граница.
  const tie = new Float32Array(classes.length * AROUND.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      AROUND.forEach(([dx, dy], n) => {
        if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) return;
        const j = i + dy * width + dx;
        const gap = (labs[3 * i] - labs[3 * j]) ** 2 + (labs[3 * i + 1] - labs[3 * j + 1]) ** 2 + (labs[3 * i + 2] - labs[3 * j + 2]) ** 2;
        tie[i * AROUND.length + n] = DISAGREE * Math.exp(-gap / 16);
      });
    }
  }
  const votes = new Float32Array(count);
  for (let round = 0; round < AGREE_ROUNDS; round++) {
    let changed = 0;
    for (let i = 0; i < classes.length; i++) {
      votes.fill(0);
      let mixed = false;
      for (let n = 0; n < AROUND.length; n++) {
        const w = tie[i * AROUND.length + n];
        if (w === 0) continue;
        const other = classes[i + AROUND[n][1] * width + AROUND[n][0]];
        votes[other] += w;
        if (other !== classes[i]) mixed = true;
      }
      if (!mixed) continue;
      let best = classes[i];
      for (let k = 0; k < count; k++) if (cost[i * count + k] - votes[k] < cost[i * count + best] - votes[best]) best = k;
      if (best !== classes[i]) {
        classes[i] = best;
        changed++;
      }
    }
    if (!changed) break;
  }
  return classes;
}

/** Направления поперёк границы. */
const ACROSS = [[1, 0], [0, 1], [1, 1], [1, -1]];
/** Смесь двух цветов узнаётся с такой точностью, единицы ΔE. */
const MIX_ERROR = 9;
/** Тонкая линия видна, если отличается от фона с обеих сторон хотя бы на столько. */
const LINE_CONTRAST = 8;
/** Насколько дороже класс, до которого тонкая линия дотягивает не полностью. */
const FAINT_LINE = 14;

/**
 * Пиксели на границе смешаны из двух цветов и похожи на третий. Если цвет лежит между цветами по обе
 * стороны, пиксель отходит к ближнему из них. А у тонкой линии на ровном фоне из смеси вычитается фон.
 */
function splitMixed(classes: Uint8Array, labs: Float32Array, width: number, height: number, centers: readonly Center[]): void {
  const steps = ACROSS.map(([dx, dy]) => dy * width + dx);
  const reach = steps.flatMap((step) => [-2, -1, 1, 2].map((k) => k * step));
  for (let round = 0; round < 3; round++) {
    const before = Uint8Array.from(classes);
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const i = y * width + x;
        // Внутри заливки делать нечего, а таких пикселей большинство.
        let inner = true;
        for (let k = 0; inner && k < reach.length; k++) inner = before[i + reach[k]] === before[i];
        if (inner) continue;
        const color: Lab = [labs[3 * i], labs[3 * i + 1], labs[3 * i + 2]];
        let bestError = MIX_ERROR;
        let result = -1;
        for (const step of steps) {
          for (let pair = 0; pair < 4; pair++) {
            const p = before[i - (1 + (pair >> 1)) * step];
            const q = before[i + (1 + (pair & 1)) * step];
            if (p === q || p === before[i] || q === before[i]) continue;
            const mix = between(color, centers[p].lab, centers[q].lab);
            if (mix.error < bestError) [bestError, result] = [mix.error, mix.share < 0.5 ? p : q];
          }
        }
        if (result >= 0) {
          classes[i] = result;
          continue;
        }
        const line = round === 0 ? lineClass(before, labs, i, width, centers) : -1;
        if (line >= 0) classes[i] = line;
      }
    }
  }
}

/** Насколько цвет похож на смесь p и q и какова в ней доля q. */
function between(color: Lab, p: Lab, q: Lab): { error: number; share: number } {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const length = d[0] ** 2 + d[1] ** 2 + d[2] ** 2 || 1;
  const share = clamp(((color[0] - p[0]) * d[0] + (color[1] - p[1]) * d[1] + (color[2] - p[2]) * d[2]) / length, 0, 1);
  return { share, error: Math.hypot(color[0] - p[0] - share * d[0], color[1] - p[1] - share * d[1], color[2] - p[2] - share * d[2]) };
}

/** Класс тонкой линии: сквозь неё просвечивает фон, поэтому ищется цвет, смесь которого с фоном даёт такой пиксель. */
function lineClass(classes: Uint8Array, labs: Float32Array, i: number, width: number, centers: readonly Center[]): number {
  const color: Lab = [labs[3 * i], labs[3 * i + 1], labs[3 * i + 2]];
  let contrast = LINE_CONTRAST;
  let ground = -1;
  for (const [dx, dy] of ACROSS) {
    const step = 2 * (dy * width + dx);
    const [p, q] = [classes[i - step], classes[i + step]];
    if (p !== q) continue;
    const gap = Math.min(...[i - step, i + step].map((j) => Math.hypot(color[0] - labs[3 * j], color[1] - labs[3 * j + 1], color[2] - labs[3 * j + 2])));
    if (gap > contrast) [contrast, ground] = [gap, p];
  }
  if (ground < 0) return -1;
  let [best, bestCost] = [-1, Infinity];
  for (let k = 0; k < centers.length; k++) {
    if (k === ground) continue;
    const { error, share } = between(color, centers[ground].lab, centers[k].lab);
    const cost = error + FAINT_LINE * (1 - share);
    if (share > 0.35 && cost < bestCost) [best, bestCost] = [k, cost];
  }
  return best;
}

/** Островки меньше этого числа пикселей, похожие на соседний цвет, сливаются с ним. */
const SPECK = 12;
const SPECK_CONTRAST = 14;

function dropSpecks(classes: Uint8Array, cost: Float32Array, width: number, count: number): void {
  const seen = new Uint8Array(classes.length);
  for (let start = 0; start < classes.length; start++) {
    if (seen[start]) continue;
    const own = classes[start];
    const area = [start];
    const around = new Map<number, number>();
    seen[start] = 1;
    for (let n = 0; n < area.length; n++) {
      const i = area[n];
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= classes.length) continue;
        if (classes[j] !== own) around.set(classes[j], (around.get(classes[j]) ?? 0) + 1);
        else if (!seen[j]) {
          seen[j] = 1;
          area.push(j);
        }
      }
    }
    if (area.length >= SPECK || !around.size) continue;
    const [other] = [...around].reduce((best, item) => (item[1] > best[1] ? item : best));
    const worse = area.reduce((sum, i) => sum + cost[i * count + other] - cost[i * count + own], 0) / area.length;
    if (worse < SPECK_CONTRAST) for (const i of area) classes[i] = other;
  }
}

/* ---------- Доли и соседство ---------- */

function measureLayout(classes: Uint8Array, width: number, height: number, count: number): Pick<ReferenceAnalysis, 'shares' | 'paperShare' | 'neighbours'> {
  const area = new Float64Array(count);
  const edges = Array.from({ length: count }, () => new Float64Array(count));
  const border = new Float64Array(count);
  const meet = (p: number, q: number): void => {
    if (p === q) return;
    if (p < count) border[p]++;
    if (q < count) border[q]++;
    if (p < count && q < count) {
      edges[p][q]++;
      edges[q][p]++;
    }
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (classes[i] < count) area[classes[i]]++;
      if (x + 1 < width) meet(classes[i], classes[i + 1]);
      if (y + 1 < height) meet(classes[i], classes[i + width]);
    }
  }
  const shares = Array.from(area, (n) => n / classes.length);
  return {
    shares,
    paperShare: 1 - shares.reduce((sum, share) => sum + share, 0),
    neighbours: edges.map((row, i) => Array.from(row, (n) => (border[i] ? n / border[i] : 0))),
  };
}
