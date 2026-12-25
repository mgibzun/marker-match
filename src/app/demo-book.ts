/**
 * Выдуманная книга для демонстрации: путь «страница по номеру» без настоящего файла палитр.
 * Все цвета придуманы для рисунка из demo-picture.ts: днём, осенним вечером и зимней ночью.
 */
import { srgbToLab } from '../core/index.ts';
import type { BookPalettes, Rgb } from '../core/index.ts';

/** Значки рисунка по порядку полоски. */
export const DEMO_SYMBOLS = [...'1234567890abcdefghjkmnp'];

/** Цвета страниц в порядке DEMO_SYMBOLS. */
const PAGES = [
  '2b2a33 5f6f86 c9cfd8 8fcbe6 5d8aa8 48566e 7f8fb5 4f8f3f 7db84a f2d65c eda866 c0503a 8e3530 6b3f26 a9744a a85a40 3d2c20 6a4c34 d5b78c a3c768 6fa652 447a48 e2d3b0',
  '2a2230 ecd07c eec4b0 e58a62 8a5278 4d3560 b0688a bd5533 dc8c3c f5d074 b5705a 6d3040 4e2432 3f2e42 8a5d4c 92485a 36261f 5f4136 c49b7c b48b44 90632f 6a4628 a57460',
  '222738 f0c866 cfdce8 36507f 5e78a4 40476e 8084b4 34706a 5fa096 ece4c6 b68d6c 88394f 5a2a42 4c372f 7a6c74 9c5262 2e2826 584640 9cb2ce bccddd 8daccb 668ab0 8d808a',
];

/** Краски страницы для рисунка: значок → цвет CSS. */
export const demoColors = (page: number): Record<string, string> =>
  Object.fromEntries(PAGES[page].split(' ').map((hex, k) => [DEMO_SYMBOLS[k], `#${hex}`]));

const rgbOf = (hex: string): Rgb => [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

export const demoBook = (): BookPalettes => ({
  id: 'demo-house',
  title: 'Домик у горы (выдуманная книга)',
  pages: PAGES.map((colors, i) => ({
    page: i + 1,
    colors: colors.split(' ').map((hex, k) => ({ symbol: DEMO_SYMBOLS[k], lab: srgbToLab(rgbOf(hex)) })),
  })),
});
