/**
 * Тон снимка карточки. Телефон обрабатывает каждый кадр по-своему: одна и та же краска на солнце и в
 * комнате выходит разной по светлоте на 5–13 L, а оттенок почти не меняется. На каждой карточке есть
 * одна и та же печать: семь цветных букв логотипа и чёрный заголовок. Насколько их светлота на снимке
 * отличается от эталонной, настолько же, с известной долей, сдвинуты и краски.
 */
import { linearToLab } from './color.ts';
import type { LinearRgb } from './color.ts';
import { rectQuad } from './geometry.ts';
import type { Homography } from './geometry.ts';
import { sampleZone } from './measure.ts';
import { median, quantile } from './stats.ts';
import type { Tone } from './tone.ts';
import type { Lab, RasterImage } from './types.ts';

/** Карточка, для которой известно место печати: 6 строк по 12 образцов, заголовок сверху. */
const ROWS = 6;
const COLS = 12;

/** Место буквы над сеткой образцов в шагах сетки и сектор её оттенка, градусы. */
interface Letter {
  from: number;
  to: number;
  hue: [number, number];
}
/** Логотип ACRYLIC, слева направо. */
const LETTERS: Letter[] = [
  { from: 8.65, to: 9.23, hue: [5, 50] }, // A, красная
  { from: 9.1, to: 9.65, hue: [285, 342] }, // C, фиолетовая
  { from: 9.5, to: 9.98, hue: [90, 126] }, // R, салатовая
  { from: 9.79, to: 10.32, hue: [215, 272] }, // Y, голубая
  { from: 10.15, to: 10.62, hue: [130, 178] }, // L, зелёная
  { from: 10.45, to: 10.8, hue: [262, 306] }, // I, тёмно-синяя
  { from: 10.58, to: 11.15, hue: [5, 50] }, // C, красная
];
const LETTER_TOP = -1.78;
const LETTER_BOTTOM = -1.22;
/** Бумага вокруг логотипа: [u0, v0, u1, v1]. */
const LOGO_PAPER = [8.65, -1.92, 11.15, -0.75] as const;
/** Три слова чёрного заголовка. */
const WORDS = [[-0.1, -1.83, 3.23, -0.92], [3.4, -1.83, 6.15, -0.75], [6.32, -1.83, 8.19, -0.92]] as const;
/** Слабее этой насыщенности — бумага или кайма, а не буква. */
const LETTER_CHROMA = 15;
/** Сердцевина буквы: пиксели от самых насыщенных 10 % до половины. */
const CORE = [0.1, 0.5];
/** Буква видна, если её сердцевина занимает такую долю места. */
const CORE_SHARE = 0.04;

/** Печать на снимке относительно бумаги рядом. null — опора не видна. */
export interface PrintLevels {
  /** Светлота букв логотипа. */
  letters: (number | null)[];
  /** Насыщенность букв относительно эталона, медиана: блик на логотипе её разбавляет. */
  vivid: number;
  /** Чёрный заголовка: самое тёмное из трёх слов, потому что блик только осветляет. */
  black: number | null;
}

/** Опоры, у которых светлота близка: чем больше букв в опоре, тем меньше ошибка. */
const GROUPS: { letters: number[]; share: number }[] = [
  { letters: [1, 5], share: 0.65 }, // фиолетовая и тёмно-синяя
  { letters: [0, 6], share: 0.76 }, // красные
  { letters: [3, 4], share: 0.85 }, // голубая и зелёная
  { letters: [2], share: 0.82 }, // салатовая
];
/**
 * Эталон: светлота печати на снимках, где краски карточек сходятся с красками на страницах книги
 * (четыре карточки на солнце, 23.12.2026). Константы и доли считает scripts/core-fit-tone.ts.
 */
const LETTER_CHROMAS = [56.9, 29, 50.2, 30.4, 37.5, 28.1, 45.3];
const LETTER_LEVELS = [60.3, 54.2, 90.1, 74.8, 74.8, 56.7, 67.8];
const BLACK_LEVEL = 14.8;
/** Печать глянцевая и сдвигается сильнее краски: на краску приходится такая доля сдвига. */
const BLACK_SHARE = 0.97;
/**
 * Буквы бледнее эталона во столько раз — на логотипе блик, и светлота букв ничего не значит. На всех
 * девяти снимках не ниже 0,95, при блике в десятую долю яркости бумаги — 0,74–0,88.
 */
const MIN_VIVID = 0.9;
/** Поправка больше этой — печать прочитана неверно. */
const MAX_LIFT = 22;
const MIN_LIFT = -9;

/** Поправка для снимка карточки. h — координаты сетки (столбец, строка) → фото. null — печать не найдена. */
export function cardTone(image: RasterImage, h: Homography, rows: number, cols: number): Tone | null {
  if (rows !== ROWS || cols !== COLS) return null;
  return toneOf(readPrint(image, h));
}

/** Поправка по светлоте печати. null — опор мало или они противоречат друг другу. */
export function toneOf({ letters, black, vivid }: PrintLevels): Tone | null {
  if (black === null || vivid < MIN_VIVID) return null;
  const knots: Tone['knots'] = [[black, BLACK_SHARE * (BLACK_LEVEL - black)]];
  for (const group of GROUPS) {
    const seen = group.letters.flatMap((k) => {
      const level = letters[k];
      return level === null ? [] : [{ level, gap: LETTER_LEVELS[k] - level }];
    });
    if (!seen.length) return null;
    const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
    knots.push([mean(seen.map(({ level }) => level)), group.share * mean(seen.map(({ gap }) => gap))]);
  }
  knots.push([100, 0]);
  const ordered = knots.every(([level], i) => i === 0 || level > knots[i - 1][0] + 1);
  const sane = knots.every(([, lift]) => lift < MAX_LIFT && lift > MIN_LIFT);
  // После поправки тёмное не должно стать светлее светлого.
  const monotone = knots.every(([level, lift], i) => i === 0 || level + lift > knots[i - 1][0] + knots[i - 1][1]);
  return ordered && sane && monotone ? { knots } : null;
}

/** Измерить печать над сеткой. */
export function readPrint(image: RasterImage, h: Homography): PrintLevels {
  const paper = paperLevel(patches(image, h, LOGO_PAPER));
  const cores = LETTERS.map(({ from, to, hue }) => {
    const labs = relative(patches(image, h, [from, LETTER_TOP, to, LETTER_BOTTOM]), paper);
    const own = labs
      .map((lab) => ({ level: lab[0], chroma: Math.hypot(lab[1], lab[2]), angle: ((Math.atan2(lab[2], lab[1]) * 180) / Math.PI + 360) % 360 }))
      .filter(({ chroma, angle }) => chroma > LETTER_CHROMA && angle >= hue[0] && angle < hue[1])
      .sort((p, q) => q.chroma - p.chroma);
    const core = own.slice(Math.floor(CORE[0] * own.length), Math.floor(CORE[1] * own.length));
    if (core.length < 12 || core.length < CORE_SHARE * labs.length) return null;
    return { level: median(core.map(({ level }) => level)), chroma: median(core.map(({ chroma }) => chroma)) };
  });
  const vivid = cores.flatMap((core, k) => (core ? [core.chroma / LETTER_CHROMAS[k]] : []));
  const words = WORDS.map((word) => {
    const pixels = patches(image, h, word);
    const levels = relative(pixels, paperLevel(pixels)).map(([l]) => l).sort((p, q) => p - q);
    // Буквы занимают около пятой части места слова.
    return levels.length ? median(levels.slice(Math.floor(0.02 * levels.length), Math.floor(0.12 * levels.length))) : 100;
  });
  const black = Math.min(...words);
  return { letters: cores.map((core) => core && core.level), vivid: vivid.length ? median(vivid) : 0, black: black < 40 ? black : null };
}

/** Пиксели прямоугольника кусочками: sampleZone берёт не больше 56 отсчётов на сторону. */
function patches(image: RasterImage, h: Homography, [u0, v0, u1, v1]: readonly [number, number, number, number]): Float64Array {
  const size = 0.3;
  const [nu, nv] = [Math.ceil((u1 - u0) / size), Math.ceil((v1 - v0) / size)];
  const parts: Float64Array[] = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const [a, b] = [u0 + (i * (u1 - u0)) / nu, v0 + (j * (v1 - v0)) / nv];
      parts.push(sampleZone(image, rectQuad(h, a, b, a + (u1 - u0) / nu, b + (v1 - v0) / nv)));
    }
  }
  const all = new Float64Array(parts.reduce((sum, part) => sum + part.length, 0));
  let filled = 0;
  for (const part of parts) {
    all.set(part, filled);
    filled += part.length;
  }
  return all;
}

const paperLevel = (pixels: Float64Array): LinearRgb =>
  [0, 1, 2].map((c) => Math.max(1e-4, quantile(pixels.filter((_, i) => i % 3 === c), 0.8))) as LinearRgb;

const relative = (pixels: Float64Array, white: LinearRgb): Lab[] =>
  Array.from({ length: pixels.length / 3 }, (_, i) => linearToLab(pixels[3 * i] / white[0], pixels[3 * i + 1] / white[1], pixels[3 * i + 2] / white[2]));
