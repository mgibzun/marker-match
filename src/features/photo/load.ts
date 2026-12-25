/** Фото из файла → растр для ядра и картинка для экрана (ТЗ 6.1, пункт 1). */
import type { JpegEncoder } from '../../ai/index.ts';
import type { Point, RasterImage } from '../../core/index.ts';
import type { Picture } from '../../ui/photo-view.ts';

export const MAX_SIDE = 3000;

export interface Photo extends Picture {
  image: RasterImage;
}

function decode(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Браузер не смог открыть фото'));
    img.src = url;
  });
}

/** Поворот из EXIF браузер учитывает сам: naturalWidth/Height и drawImage уже повёрнуты. */
export async function loadPhoto(file: Blob): Promise<Photo> {
  const url = URL.createObjectURL(file);
  try {
    const img = await decode(url);
    const shrink = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * shrink));
    const height = Math.max(1, Math.round(img.naturalHeight * shrink));
    const { canvas, ctx } = makeCanvas(width, height);
    // Прозрачный фон считаем бумагой.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(canvas) : canvas;
    return { image: { width, height, data }, bitmap, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Вырезать прямоугольник, при необходимости уменьшив. move переводит точки фото в точки вырезки. */
export function cropPhoto(
  photo: Photo,
  area: { left: number; top: number; width: number; height: number },
  maxSide: number,
): { part: Photo; move: (point: Point) => Point; scale: number } {
  const left = Math.max(0, Math.floor(area.left));
  const top = Math.max(0, Math.floor(area.top));
  const wide = Math.max(1, Math.min(photo.width, Math.ceil(area.left + area.width)) - left);
  const tall = Math.max(1, Math.min(photo.height, Math.ceil(area.top + area.height)) - top);
  const scale = Math.min(1, maxSide / Math.max(wide, tall));
  const [width, height] = [Math.max(1, Math.round(wide * scale)), Math.max(1, Math.round(tall * scale))];
  const { canvas, ctx } = makeCanvas(width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo.bitmap, left, top, wide, tall, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  return {
    part: { image: { width, height, data }, bitmap: canvas, width, height },
    move: ({ x, y }) => ({ x: (x - left) * scale, y: (y - top) * scale }),
    scale,
  };
}

function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Браузер не даёт рисовать на холсте');
  return { canvas, ctx };
}

/** Сохранённая картинка из строки data: → растр заданного размера. */
export async function readPicture(source: string, width: number, height: number): Promise<RasterImage> {
  const { ctx } = makeCanvas(width, height);
  ctx.drawImage(await decode(source), 0, 0, width, height);
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

/** Для модуля распознавания: растр → JPEG в base64 без префикса data:. */
export const encodeJpeg: JpegEncoder = async (image, quality) => {
  const { canvas, ctx } = makeCanvas(image.width, image.height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  const url = canvas.toDataURL('image/jpeg', quality > 1 ? quality / 100 : quality);
  if (!url.startsWith('data:image/jpeg')) throw new Error('Не удалось сжать фото');
  return url.slice(url.indexOf(',') + 1);
};
