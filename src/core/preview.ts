/** Превью страницы её маркерами: цвета полоски заменяются цветами маркеров (ТЗ FR-36). */
import { fromLinear, LINEAR_LUT } from './color.ts';
import { median } from './stats.ts';
import type { ReferenceAnalysis, RasterImage, Rgb } from './types.ts';

const PAPER_CLASS = 255;

/**
 * Заливки ровные, без растра. На границах пиксель смешан из двух цветов: доля каждого снята с
 * образца, поэтому края остаются гладкими, а тонкие контуры — такой же толщины и плотности.
 */
export function renderPreview({ picture, classes }: ReferenceAnalysis, colors: (Rgb | null)[]): RasterImage {
  const { width, height, data } = picture;
  const printed = printedColors(picture, classes, colors.length);
  const inks = printed.map((own, k) => (k < colors.length && colors[k] ? (colors[k] as Rgb).map((v) => LINEAR_LUT[v]) : own));
  const slot = (k: number): number => (k === PAPER_CLASS || k >= colors.length ? colors.length : k);
  const out = new Uint8ClampedArray(4 * width * height).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const own = slot(classes[i]);
      // Сосед другого цвета, смесью с которым лучше всего объясняется пиксель образца.
      let [other, share] = [own, 0];
      let best = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
          const k = slot(classes[i + dy * width + dx]);
          if (k === own || k === other) continue;
          let [along, length] = [0, 0];
          for (let c = 0; c < 3; c++) {
            const d = printed[k][c] - printed[own][c];
            along += d * (LINEAR_LUT[data[4 * i + c]] - printed[own][c]);
            length += d * d;
          }
          const t = Math.min(0.5, along / Math.max(length, 1e-6));
          if (t * t * length > best) [best, other, share] = [t * t * length, k, t];
        }
      }
      for (let c = 0; c < 3; c++) out[4 * i + c] = fromLinear((1 - share) * inks[own][c] + share * inks[other][c]);
    }
  }
  return { width, height, data: out };
}

/** Цвет каждого класса на образце, линейный RGB: медиана по пикселям, у которых все соседи того же класса. Последний — бумага. */
function printedColors({ width, height, data }: RasterImage, classes: Uint8Array, count: number): number[][] {
  const inner = Array.from({ length: count }, (): number[] => []);
  const any = Array.from({ length: count }, (): number[] => []);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const k = classes[i];
      if (k >= count) continue;
      any[k].push(i);
      if (classes[i - 1] === k && classes[i + 1] === k && classes[i - width] === k && classes[i + width] === k) inner[k].push(i);
    }
  }
  const colors = inner.map((list, k) => {
    const from = list.length >= 20 ? list : any[k];
    return from.length ? [0, 1, 2].map((c) => median(from.map((i) => LINEAR_LUT[data[4 * i + c]]))) : [1, 1, 1];
  });
  return [...colors, [1, 1, 1]];
}
