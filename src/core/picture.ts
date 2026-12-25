/** Картинка цветного образца: уточнение рамки, выпрямление, выравнивание света (ТЗ FR-36). */
import { luminance } from './color.ts';
import type { LinearRgb } from './color.ts';
import { applyHomography, distance, inside, quadHomography, sampleLinear } from './geometry.ts';
import type { Homography } from './geometry.ts';
import { paperColor } from './measure.ts';
import { clamp, leastSquares, quantile, tukeyWeights } from './stats.ts';
import type { Point, Quad, RasterImage } from './types.ts';

/** Точек вдоль каждой стороны рамки, в которых ищется край картинки. */
const STATIONS = 40;
/** Край ищется не дальше этой доли короткой стороны от данной рамки. */
const SEARCH = 0.045;
/** Край виден, если краска или линия темнее бумаги снаружи на такую долю. */
const MIN_DROP = 0.15;
/** Насколько край может уйти между соседними точками, пиксели, и цена такого сдвига. */
const MAX_JUMP = 3;
const JUMP_COST = 0.04;
/** Насколько дешевле линия, за которой внутри видна ещё одна. */
const OUTER_LINE = 0.5;
/** Стороне верят, если край виден в такой доле точек. */
const MIN_VISIBLE = 0.4;
/** Печатная линия вокруг картинки в картинку не входит: доля короткой стороны. */
const FRAME_LINE = 0.003;

/** Выпрямленная картинка: линейный RGB относительно бумаги, тройками по строкам. */
export interface FlatPicture {
  width: number;
  height: number;
  pixels: Float32Array;
  /** Все четыре стороны рамки привязаны к краю картинки, и полоска осталась снаружи. */
  framed: boolean;
}

/** (u, v) в долях картинки → точка фото. */
type PictureMap = (u: number, v: number) => Point;

/**
 * Выпрямить картинку и привести свет к бумаге вокруг неё. strip — точная рамка полоски, если она
 * найдена: её квадраты стоят у самого края и не должны сойти ни за край картинки, ни за бумагу.
 */
export function flattenPicture(image: RasterImage, frame: Quad, strip: Quad | null, maxSide: number): FlatPicture {
  // Край картинки бывает в десятке пикселей от полоски, а бумагу у самих квадратов брать нельзя.
  const nearStrip = (margin: number): ((p: Point) => boolean) => (strip ? insideStrip(strip, margin) : () => false);
  const { map, fitted } = fitFrame(image, frame, nearStrip(0.05));
  const corners: Quad = [map(0, 0), map(1, 0), map(1, 1), map(0, 1)];
  const [w, h] = [
    (distance(corners[0], corners[1]) + distance(corners[3], corners[2])) / 2,
    (distance(corners[0], corners[3]) + distance(corners[1], corners[2])) / 2,
  ];
  const scale = maxSide / Math.max(w, h);
  const [width, height] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
  const paper = paperField(image, map, nearStrip(0.3));
  const pixels = new Float32Array(3 * width * height);
  // Каждый пиксель — среднее по своей площади на фото: так усредняется типографский растр.
  const fine = clamp(Math.ceil(1 / scale), 1, 4);
  const sample = new Float64Array(3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      for (let j = 0; j < fine; j++) {
        for (let i = 0; i < fine; i++) {
          const p = map((x + (i + 0.5) / fine) / width, (y + (j + 0.5) / fine) / height);
          sampleLinear(image, p.x, p.y, sample, 0);
          for (let c = 0; c < 3; c++) sum[c] += sample[c];
        }
      }
      const white = paper((x + 0.5) / width, (y + 0.5) / height);
      for (let c = 0; c < 3; c++) pixels[3 * (y * width + x) + c] = sum[c] / (fine * fine * white[c]);
    }
  }
  return { width, height, pixels, framed: fitted === 4 && !(strip && overlaps(corners, strip)) };
}

/** Рамка захватила полоску: значит, вместо картинки найдена печатная рамка вокруг неё. */
function overlaps(picture: Quad, strip: Quad): boolean {
  const toPicture = quadToUnit(picture);
  const { x, y } = applyHomography(toPicture, (strip[0].x + strip[2].x) / 2, (strip[0].y + strip[2].y) / 2);
  return x > 0 && x < 1 && y > 0 && y < 1;
}

/** Точка на полоске или рядом с ней, margin — в долях стороны квадрата. */
function insideStrip(strip: Quad, margin: number): (p: Point) => boolean {
  const toStrip = quadToUnit(strip);
  const length = (distance(strip[0], strip[1]) + distance(strip[3], strip[2])) / 2;
  const side = (distance(strip[0], strip[3]) + distance(strip[1], strip[2])) / 2;
  const [mu, mv] = [(margin * side) / length, margin];
  return (p) => {
    const { x, y } = applyHomography(toStrip, p.x, p.y);
    return x > -mu && x < 1 + mu && y > -mv && y < 1 + mv;
  };
}

function quadToUnit(quad: Quad): Homography {
  const h = quadHomography(quad);
  // Обратная матрица 3×3 через присоединённую: масштаб гомографии роли не играет.
  const [a, b, c, d, e, f, g, i, j] = h;
  return [e * j - f * i, c * i - b * j, b * f - c * e, f * g - d * j, a * j - c * g, c * d - a * f, d * i - e * g, b * g - a * i, a * e - b * d];
}

/* ---------- Край картинки ---------- */

interface Side {
  at: (s: number) => Point;
  /** Единичный вектор внутрь картинки. */
  inward: Point;
}

/** Привязать рамку к краю картинки. У раскрытой книги стороны изогнуты, поэтому сдвиг каждой — кубическая кривая. */
function fitFrame(image: RasterImage, frame: Quad, isStrip: (p: Point) => boolean): { map: PictureMap; fitted: number } {
  const h = quadHomography(frame);
  const at = (u: number, v: number): Point => applyHomography(h, u, v);
  const inwardOf = (a: Point, b: Point, opposite: Point): Point => {
    const length = distance(a, b) || 1;
    const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    const sign = Math.sign((opposite.x - a.x) * normal.x + (opposite.y - a.y) * normal.y) || 1;
    return { x: sign * normal.x, y: sign * normal.y };
  };
  const [tl, tr, br, bl] = frame;
  const sides: Side[] = [
    { at: (s) => at(s, 0), inward: inwardOf(tl, tr, bl) },
    { at: (s) => at(s, 1), inward: inwardOf(bl, br, tl) },
    { at: (s) => at(0, s), inward: inwardOf(tl, bl, tr) },
    { at: (s) => at(1, s), inward: inwardOf(tr, br, tl) },
  ];
  const short = Math.min(distance(tl, tr), distance(bl, br), distance(tl, bl), distance(tr, br));
  const found = sides.map((side) => fitSide(image, side, SEARCH * short, isStrip));
  const inset = FRAME_LINE * short + 1;
  const [top, bottom, left, right] = found.map((offset) => (s: number) => (offset ? offset(s) + inset : 0));
  const map: PictureMap = (u, v) => {
    const p = at(u, v);
    const push = [(1 - v) * top(u), v * bottom(u), (1 - u) * left(v), u * right(v)];
    sides.forEach(({ inward }, k) => {
      p.x += push[k] * inward.x;
      p.y += push[k] * inward.y;
    });
    return p;
  };
  return { map, fitted: found.filter(Boolean).length };
}

/** Сдвиг края внутрь от стороны рамки в пикселях. null — края не видно, сторона остаётся как есть. */
function fitSide(image: RasterImage, side: Side, reach: number, isStrip: (p: Point) => boolean): ((s: number) => number) | null {
  const span = Math.ceil(reach);
  const count = 2 * span + 1;
  const before = 8;
  const after = 14;
  const ink = new Float64Array(3);
  const places = Array.from({ length: STATIONS }, (_, i) => (i + 0.5) / STATIONS);
  const profiles = places.map((s) => {
    const origin = side.at(s);
    return Float64Array.from({ length: count + before + after }, (_, k) => {
      const t = k - span - before;
      let sum = 0;
      for (let j = -1; j <= 1; j++) {
        // Поперёк стороны — inward, вдоль — перпендикуляр к нему.
        const p = { x: origin.x + t * side.inward.x - 2 * j * side.inward.y, y: origin.y + t * side.inward.y + 2 * j * side.inward.x };
        if (!inside(image, p.x, p.y) || isStrip(p)) return NaN;
        sampleLinear(image, p.x, p.y, ink, 0);
        sum += luminance(ink[0], ink[1], ink[2]) / 3;
      }
      return sum;
    });
  });
  // Снаружи — бумага, на самом краю — линия или краска, внутри чаще всего краска.
  const scores = profiles.map((profile) => {
    // Свет вдоль стороны меняется, поэтому бумага у каждой точки своя.
    const paper = quantile(Array.from(profile).filter(Number.isFinite), 0.9);
    const outerLine = new Uint8Array(count);
    const score = Float64Array.from({ length: count }, (_, k) => {
      const at = k + before;
      const mean = (from: number, to: number): number => {
        let sum = 0;
        for (let i = from; i <= to; i++) sum += profile[at + i];
        return sum / (to - from + 1);
      };
      const outside = mean(-7, -3);
      if (!(outside > 0.7 * paper)) return 0;
      const drop = 1 - mean(0, 1) / outside;
      const deep = clamp(1 - mean(5, 13) / outside, 0, 1);
      if (drop <= MIN_DROP) return 0;
      if (deep < 0.1) outerLine[k] = 1;
      return drop + 0.5 * deep - 0.3 * (Math.abs(k - span) / span);
    });
    // Вокруг картинки напечатана ещё одна рамка. Если за линией снова бумага, а дальше внутри есть
    // другая линия, край картинки — та, внутренняя.
    let inner = false;
    for (let k = count - 1; k >= 0; k--) {
      if (k + 8 < count && score[k + 8] > 0) inner = true;
      if (inner && outerLine[k]) score[k] = Math.max(0.01, score[k] - OUTER_LINE);
    }
    return score;
  });
  const path = smoothPath(scores);
  const visible = path.map((k, i) => (scores[i][k] > 0 ? 1 : 0));
  if (visible.filter(Boolean).length < MIN_VISIBLE * STATIONS) return null;
  const offsets = path.map((k) => k - span);
  const terms = (s: number): number[] => [1, s, s * s, s * s * s];
  const design = places.map(terms);
  let weights: ArrayLike<number> = visible;
  let fit: number[] | null = null;
  for (let round = 0; round < 4; round++) {
    fit = leastSquares(design, offsets, weights);
    if (!fit) return null;
    const now = fit;
    weights = tukeyWeights(design.map((row, i) => offsets[i] - dot(row, now)), visible, 1);
  }
  const curve = fit as number[];
  return (s) => dot(terms(s), curve);
}

/** Путь по одному месту на точку с наибольшей суммой оценок и без резких скачков. */
function smoothPath(scores: readonly Float64Array[]): number[] {
  const n = scores[0].length;
  let best = Float64Array.from(scores[0]);
  const from: Int32Array[] = [];
  for (let i = 1; i < scores.length; i++) {
    const next = new Float64Array(n);
    const back = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      let top = -Infinity;
      for (let j = Math.max(0, k - MAX_JUMP); j <= Math.min(n - 1, k + MAX_JUMP); j++) {
        const value = best[j] - JUMP_COST * (j - k) ** 2;
        if (value > top) [top, back[k]] = [value, j];
      }
      next[k] = top + scores[i][k];
    }
    best = next;
    from.push(back);
  }
  const path = [best.indexOf(Math.max(...best))];
  for (let i = from.length - 1; i >= 0; i--) path.unshift(from[i][path[0]]);
  return path;
}

/* ---------- Свет ---------- */

/** Бумага меряется снаружи от картинки в этом поясе, доли её размера: ближе светлая кайма от резкости камеры. */
const PAPER_FROM = 0.012;
const PAPER_TO = 0.03;
const PAPER_STATIONS = 16;

/** Цвет бумаги в любой точке картинки: гладкая поверхность второго порядка по бумаге вокруг. */
function paperField(image: RasterImage, map: PictureMap, isStrip: (p: Point) => boolean): (u: number, v: number) => LinearRgb {
  const spots: { u: number; v: number; color: LinearRgb }[] = [];
  const pixel = new Float64Array(3);
  for (let side = 0; side < 4; side++) {
    for (let i = 0; i < PAPER_STATIONS; i++) {
      const found: number[] = [];
      for (let j = 0; j < 8; j++) {
        for (let k = 0; k < 6; k++) {
          const along = (i + (j + 0.5) / 8) / PAPER_STATIONS;
          const out = PAPER_FROM + ((k + 0.5) / 6) * (PAPER_TO - PAPER_FROM);
          const [u, v] = [[along, -out], [along, 1 + out], [-out, along], [1 + out, along]][side];
          const p = map(u, v);
          if (!inside(image, p.x, p.y) || isStrip(p)) continue;
          sampleLinear(image, p.x, p.y, pixel, 0);
          found.push(pixel[0], pixel[1], pixel[2]);
        }
      }
      const color = found.length >= 3 * 16 ? paperColor(Float64Array.from(found)) : null;
      const along = (i + 0.5) / PAPER_STATIONS;
      const out = (PAPER_FROM + PAPER_TO) / 2;
      const [u, v] = [[along, -out], [along, 1 + out], [-out, along], [1 + out, along]][side];
      if (color) spots.push({ u, v, color });
    }
  }
  if (!spots.length) return () => [1, 1, 1];
  // Рядом с картинкой может оказаться соседний образец или стол: они темнее бумаги.
  const level = quantile(spots.map(({ color }) => luminance(...color)), 0.75);
  const valid = spots.map(({ color }) => (luminance(...color) > 0.5 * level ? 1 : 0));
  const terms = (u: number, v: number): number[] => (spots.length >= 12 ? [1, u, v, u * u, u * v, v * v] : [1]);
  const design = spots.map(({ u, v }) => terms(u, v));
  const channels = [0, 1, 2].map((c) => {
    const values = spots.map(({ color }) => Math.log(Math.max(color[c], 1e-4)));
    let weights: ArrayLike<number> = valid;
    let fit = leastSquares(design, values, weights);
    for (let round = 0; round < 3 && fit; round++) {
      const now = fit;
      weights = tukeyWeights(values.map((value, i) => value - dot(design[i], now)), valid, 0.01);
      fit = leastSquares(design, values, weights) ?? now;
    }
    return fit ?? [quantile(values, 0.5), ...design[0].slice(1).map(() => 0)];
  });
  return (u, v) => {
    const row = terms(u, v);
    return channels.map((fit) => Math.exp(dot(row, fit))) as LinearRgb;
  };
}

const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((sum, value, i) => sum + value * b[i], 0);
