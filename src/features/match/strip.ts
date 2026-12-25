/** Полоска цветов страницы: из измеренных цветов и маленькой картинкой с фото. */
import type { LegendSquare } from '../../core/index.ts';
import type { LegendItem } from '../../storage/types.ts';
import { h } from '../../ui/dom.ts';
import { cutOut } from '../../ui/photo-view.ts';
import { css } from '../../ui/words.ts';
import type { Photo } from '../photo/load.ts';

/** tall — вместо фото полоски над готовым кодом. */
export const colorStrip = (legend: LegendItem[], tall = false): HTMLElement =>
  h(
    'span',
    { class: tall ? 'strip tall' : 'strip', 'aria-hidden': 'true' },
    legend.map(({ rgb }) => h('span', { style: { background: css(rgb) } })),
  );

/** Квадраты с фото, выставленные в ровный ряд. Хранится вместе со страницей, поэтому маленькая. */
export function photoStrip(photo: Photo, squares: LegendSquare[]): string {
  const side = 30;
  const canvas = h('canvas', { width: side * squares.length, height: side });
  const ctx = canvas.getContext('2d');
  squares.forEach(({ quad }, i) => ctx?.drawImage(cutOut(photo, quad, side, side), i * side, 0, side, side));
  return canvas.toDataURL('image/jpeg', 0.8);
}
