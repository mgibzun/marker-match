/** Подготовка изображений к отправке: размер по правилам API, уменьшение, вырезание фрагментов. */
import type { Quad, RasterImage } from '../core/types.ts';
import { quadSize, unitToQuad } from './geometry.ts';

export interface ImageLimits {
  /** Предел длинной стороны в пикселях. */
  maxEdge: number;
  /** Предел визуальных токенов: ⌈ширина/28⌉ × ⌈высота/28⌉. */
  maxTokens: number;
}
export interface Size {
  width: number;
  height: number;
}

const PATCH = 28;

/**
 * Наибольший размер с теми же пропорциями, который сервер примет без собственного уменьшения.
 * Перенос эталонной функции resized_size из документации «Coordinates and bounding boxes».
 */
export function fitSize({ width, height }: Size, limits: ImageLimits): Size {
  const fits = (w: number, h: number): boolean => {
    const cols = Math.ceil(w / PATCH);
    const rows = Math.ceil(h / PATCH);
    return cols * PATCH <= limits.maxEdge && rows * PATCH <= limits.maxEdge && cols * rows <= limits.maxTokens;
  };
  if (fits(width, height)) return { width, height };
  if (height > width) {
    const turned = fitSize({ width: height, height: width }, limits);
    return { width: turned.height, height: turned.width };
  }
  const aspect = width / height;
  const shortSide = (w: number): number => Math.max(roundHalfEven(w / aspect), 1);
  let low = 1;
  let high = width;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle, shortSide(middle))) low = middle;
    else high = middle;
  }
  return { width: low, height: shortSide(low) };
}

/** Округление как в Python: ровно половина — к чётному. Так считает и сервер. */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return value - floor === 0.5 ? floor + (floor % 2) : Math.round(value);
}

/** Уменьшение усреднением по площади. Для увеличения не предназначено. */
export function shrink(image: RasterImage, { width, height }: Size): RasterImage {
  if (width === image.width && height === image.height) return image;
  const columns = spans(image.width, width);
  const rows = spans(image.height, height);
  const data = new Uint8ClampedArray(width * height * 4);
  const sum = new Float64Array(width * 3);
  for (let y = 0; y < height; y++) {
    sum.fill(0);
    for (const row of rows[y]) addRow(image, row, columns, sum);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = sum[x * 3 + c];
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

interface Part {
  index: number;
  weight: number;
}

/** Какие исходные пиксели и с какой долей накрывает каждый новый. Сумма долей — 1. */
function spans(from: number, to: number): Part[][] {
  const step = from / to;
  return Array.from({ length: to }, (_, i) => {
    const start = i * step;
    const end = Math.min((i + 1) * step, from);
    const parts: Part[] = [];
    for (let index = Math.floor(start); index < end; index++) {
      const weight = (Math.min(index + 1, end) - Math.max(index, start)) / (end - start);
      if (weight > 0) parts.push({ index, weight });
    }
    return parts;
  });
}

function addRow({ width, data }: RasterImage, row: Part, columns: Part[][], sum: Float64Array): void {
  for (let x = 0; x < columns.length; x++) {
    for (const { index, weight } of columns[x]) {
      const i = (row.index * width + index) * 4;
      const w = weight * row.weight;
      sum[x * 3] += data[i] * w;
      sum[x * 3 + 1] += data[i + 1] * w;
      sum[x * 3 + 2] += data[i + 2] * w;
    }
  }
}

/**
 * Выпрямленный фрагмент фото: четырёхугольник разворачивается в прямоугольник нужного размера.
 * Углы [0]→[1]→[2]→[3] становятся левым верхним, правым верхним, правым нижним и левым нижним.
 * Всё, что за краем фото, — белое.
 */
export function cutOut(image: RasterImage, quad: Quad, { width, height }: Size): RasterImage {
  const map = unitToQuad(quad);
  const source = quadSize(quad);
  // При уменьшении одной выборки на пиксель мало: мелкий текст рассыпается.
  const n = Math.min(4, Math.max(1, Math.ceil(Math.max(source.width / width, source.height / height))));
  const data = new Uint8ClampedArray(width * height * 4);
  const sum = new Float64Array(3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      sum.fill(0);
      for (let k = 0; k < n * n; k++) {
        const p = map((x + ((k % n) + 0.5) / n) / width, (y + (Math.floor(k / n) + 0.5) / n) / height);
        addSample(image, p.x - 0.5, p.y - 0.5, sum);
      }
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = sum[c] / (n * n);
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Билинейная выборка. Целая координата — центр пикселя. Вызывается миллионы раз, поэтому без массивов внутри. */
function addSample({ width, height, data }: RasterImage, x: number, y: number, sum: Float64Array): void {
  if (!(x > -0.5 && y > -0.5 && x < width - 0.5 && y < height - 0.5)) {
    for (let c = 0; c < 3; c++) sum[c] += 255;
    return;
  }
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const right = x0 + 1 < width ? 4 : 0;
  const down = y0 + 1 < height ? width * 4 : 0;
  const fx = Math.max(0, x - x0);
  const fy = Math.max(0, y - y0);
  const topRight = fx * (1 - fy);
  const bottomLeft = (1 - fx) * fy;
  const bottomRight = fx * fy;
  const topLeft = 1 - topRight - bottomLeft - bottomRight;
  const o = (y0 * width + x0) * 4;
  for (let c = 0; c < 3; c++) {
    const i = o + c;
    sum[c] += data[i] * topLeft + data[i + right] * topRight + data[i + down] * bottomLeft + data[i + down + right] * bottomRight;
  }
}
