/**
 * Где на фото снят цвет образца: чтобы показать это место рядом с цветом и передвинуть кружок, не снимая заново.
 * Фото последней сохранённой карточки и фрагменты отдельных снимков живут в памяти, пока открыто приложение.
 * На устройство снимки не записываются.
 */
import type { Lab, Measurement, Point, Quad, Tone } from '../../core/index.ts';
import type { CellColor } from '../../storage/types.ts';
import { cutOut } from '../../ui/photo-view.ts';
import type { Mark } from '../../ui/photo-view.ts';
import { cropPhoto } from '../photo/load.ts';
import type { Photo } from '../photo/load.ts';

export interface Spot {
  photo: Photo;
  /** Что показать вокруг: образец с подписью под ним. */
  quad: Quad;
  /** Середина места, где снят цвет. */
  point: Point;
  /** Само место: зона сетки или кружок. */
  mark: Mark;
  /**
   * Поправка светлоты этого фото карточки. Передаётся в каждое новое измерение по нему, иначе цвет ляжет в другую шкалу.
   * null — это не фото карточки или печать на нём не прочитана.
   */
  tone: Tone | null;
}

/** Измеренный цвет в том виде, в каком он хранится. */
export const spotColor = ({ lab, rgb, flags }: Pick<Measurement, 'lab' | 'rgb' | 'flags'>, { tone }: Pick<Spot, 'tone'>): CellColor => ({
  lab,
  rgb,
  flags,
  toned: tone !== null || undefined,
});

/** Место, выбранное кружком. from — что показывали до этого на том же фото: там видна подпись образца. */
export function circleSpot(photo: Photo, point: Point, radius: number, from: Spot | null = null): Spot {
  const [w, h] = [radius * 5, radius * 3.2];
  const near: Quad = [
    { x: point.x - w, y: point.y - h },
    { x: point.x + w, y: point.y - h },
    { x: point.x + w, y: point.y + h },
    { x: point.x - w, y: point.y + h },
  ];
  return { photo, quad: from && isInside(point, from.quad) ? from.quad : near, point, mark: { center: point, radius }, tone: from?.tone ?? null };
}

/** Точка внутри выпуклого четырёхугольника: она по одну сторону от всех его сторон. */
function isInside(point: Point, quad: Quad): boolean {
  const sides = quad.map((a, i) => {
    const b = quad[(i + 1) % 4];
    return Math.sign((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x));
  });
  return !(sides.includes(1) && sides.includes(-1));
}

export function spotPicture({ photo, quad, mark }: Spot, width = 190): HTMLCanvasElement {
  const wide = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
  const tall = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
  return cutOut(photo, quad, width, Math.min(200, Math.max(80, (width * tall) / wide)), mark);
}

/** Только нужный кусок фото с запасом вокруг: целые снимки каждого образца заняли бы слишком много памяти. */
export function snippet({ photo, quad, point, mark, tone }: Spot): Spot {
  const [xs, ys] = [quad.map(({ x }) => x), quad.map(({ y }) => y)];
  const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const { part, move, scale } = cropPhoto(photo, { left: Math.min(...xs) - w, top: Math.min(...ys) - h, width: w * 3, height: h * 3 }, 800);
  return {
    photo: part,
    quad: quad.map(move) as Quad,
    point: move(point),
    mark: 'radius' in mark ? { center: move(mark.center), radius: mark.radius * scale } : mark.map(move),
    tone,
  };
}

/* ---------- Память о местах ---------- */

/** Сколько фрагментов отдельных снимков помнить. */
const SNIPPETS = 10;
/** Номер маркера → место и снятый там цвет. */
const kept = new Map<number, { spot: Spot; lab: Lab }>();
let cardPhoto: Photo | null = null;

/** Забыть фото прежней карточки: два больших снимка сразу телефону тяжело держать. */
export function forgetCardPhoto(): void {
  for (const [number, { spot }] of [...kept]) if (spot.photo === cardPhoto) kept.delete(number);
  cardPhoto = null;
}

export function keepCardPhoto(photo: Photo): void {
  forgetCardPhoto();
  cardPhoto = photo;
}

export function keepSpot(number: number, lab: Lab, spot: Spot): void {
  kept.delete(number);
  kept.set(number, { spot, lab });
  const snippets = [...kept].filter(([, item]) => item.spot.photo !== cardPhoto);
  for (const [old] of snippets.slice(0, -SNIPPETS)) kept.delete(old);
}

/** null — фото уже закрыто или нынешний цвет маркера снят не с него. */
export function findSpot(number: number | null, lab: Lab | undefined): Spot | null {
  const found = number === null ? undefined : kept.get(number);
  return found && lab && found.lab.join() === lab.join() ? found.spot : null;
}
