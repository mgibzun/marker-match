/**
 * Палитры всех страниц книги в той же шкале, что и маркеры.
 * Цвета берутся из файла иллюстратора (python -I scripts/book-palettes.py → out/book-palettes.json), а перевод
 * «цвет из файла → цвет на бумаге» подбирается по восьми страницам, снятым на фото. Запросов к API нет.
 */
import { existsSync, readFileSync } from 'node:fs';
import { analyzeReference, deltaE2000, detectLegend } from '../src/core/index.ts';
import type { Lab, LegendDetection, Quad, ReferenceAnalysis, ReferenceLayout } from '../src/core/index.ts';
import { solveLinear } from '../src/core/stats.ts';
import { legendOf, loadPhoto, path, referenceOf } from './real-common.ts';

/* ---------- Файл иллюстратора ---------- */

interface FileColor {
  symbol: string;
  lab: Lab;
  hex: string;
  outOfScreen: boolean;
  cmyk: number[];
  note?: string;
}
interface BookFile {
  source: string;
  colorSpace: string;
  problems: string[];
  pages: { page: number; landscape: boolean; colors: FileColor[] }[];
}
if (!existsSync(path('out/book-palettes.json'))) throw new Error('Нет палитр книги. Запустите: python -I scripts/book-palettes.py');
export const bookFile = JSON.parse(readFileSync(path('out/book-palettes.json'), 'utf8')) as BookFile;
// В файле одна опечатка в регистре: «J» на странице 1.
for (const { colors } of bookFile.pages) for (const color of colors) color.symbol = color.symbol.toLowerCase();

/* ---------- Снятые страницы ---------- */

export interface Shot {
  page: number;
  title: string;
  /** Светлота проверена по карточкам маркеров: снимки на солнце и страница 6, на которой лежат известные краски. */
  anchored: boolean;
  symbols: string[];
  labs: Lab[];
  /** Доли картинки, известны только по цветному образцу. */
  shares: number[] | null;
}
/** Измеренный цвет и он же в файле. */
export interface Pair {
  shot: Shot;
  symbol: string;
  file: Lab;
  measured: Lab;
  share: number | null;
}

const quad = (...v: number[]): Quad => [{ x: v[0], y: v[1] }, { x: v[2], y: v[3] }, { x: v[4], y: v[5] }, { x: v[6], y: v[7] }];
// Рамки страницы 6 размечены глазами, те же, что в real-reference-006.ts.
const SIX_SYMBOLS = [...'1234567890abcdefhj'];
const SIX: ReferenceLayout = { picture: quad(146, 163, 1326, 131, 1395, 1750, 228, 1790), strip: { quad: quad(386, 1793, 1235, 1768, 1236, 1810, 387, 1835), count: 18 } };
const SIX_FINISHED = quad(226, 1887, 1210, 1868, 1211, 1918, 227, 1938);
/** На полосках страницы 6 эти квадраты закрашены пробами: их цвет — не печать. */
const TRIED = '89de';

const labsOf = ({ squares }: LegendDetection): Lab[] => squares.map(({ measurement }) => measurement.lab);
export const analyses = new Map<number, ReferenceAnalysis>();

async function strip(photo: string, page: number, title: string, anchored: boolean): Promise<Shot> {
  const { strip: frame, symbols } = await legendOf(photo);
  return { page, title, anchored, symbols, labs: labsOf(detectLegend(loadPhoto(photo), { quad: frame, count: symbols.length })), shares: null };
}
async function reference(photo: string, page: number, anchored: boolean): Promise<Shot> {
  let [layout, symbols] = [SIX, SIX_SYMBOLS];
  if (page !== 6) {
    const found = await referenceOf(photo);
    symbols = found.symbols;
    layout = { picture: found.picture, strip: { quad: found.strip, count: symbols.length } };
  }
  const analysis = analyzeReference(loadPhoto(photo), layout);
  analyses.set(page, analysis);
  return { page, title: 'цветной образец', anchored, symbols, labs: labsOf(analysis.legend), shares: analysis.shares };
}

export const shots: Shot[] = await Promise.all([
  strip('page-001', 1, 'полоска на солнце', true),
  strip('page-05-princesses', 5, 'старый сжатый снимок полоски', false),
  strip('page-006-partly-colored', 6, 'полоска на солнце', true),
  { page: 6, title: 'полоска в комнате', anchored: true, symbols: SIX_SYMBOLS, labs: labsOf(detectLegend(loadPhoto('page-006-finished'), { quad: SIX_FINISHED, count: 18 })), shares: null },
  reference('reference-006', 6, true),
  reference('reference-013', 13, false),
  reference('reference-015', 15, false),
  reference('reference-035', 35, false),
  strip('page-068', 68, 'полоска на солнце', true),
  strip('page-089', 89, 'полоска на солнце', true),
]);

/** Совпали ли значки снятой страницы с файлом: проверка, что издание то же. */
export const editionCheck = shots.map((shot) => {
  const inFile = bookFile.pages.find(({ page }) => page === shot.page)?.colors.map(({ symbol }) => symbol).join('') ?? '';
  return { shot, inFile, onPhoto: shot.symbols.join(''), same: inFile === shot.symbols.join('') };
});

export const pairs: Pair[] = shots.flatMap((shot) => {
  const colors = bookFile.pages.find(({ page }) => page === shot.page)?.colors ?? [];
  return shot.symbols.flatMap((symbol, i): Pair[] => {
    const file = colors.find((color) => color.symbol === symbol);
    const painted = shot.page === 6 && !shot.shares && TRIED.includes(symbol);
    return file && !painted ? [{ shot, symbol, file: file.lab, measured: shot.labs[i], share: shot.shares?.[i] ?? null }] : [];
  });
});
/** Каждая страница по одному разу: страница 6 — по цветному образцу, он точнее полосок. */
export const mainPairs = pairs.filter(({ shot }) => shot.page !== 6 || shot.shares);

/* ---------- Перевод цвета из файла в цвет на бумаге ---------- */

/** Квадратичная поправка, равная нулю на белой бумаге: белое в файле и на фото — одна и та же точка отсчёта. */
const features = ([l, a, b]: Lab): number[] => {
  const [d, u, v] = [(100 - l) / 50, a / 50, b / 50];
  return [d, u, v, d * d, u * u, v * v, d * u, d * v, u * v];
};
/** Сглаживание. От 0,03 до 1 ошибка на отложенных страницах почти одна и та же. */
const RIDGE = 0.3;

export type Translate = (lab: Lab) => Lab;
/**
 * Взвешенные наименьшие квадраты, у каждой страницы одинаковый вес. Снимкам, чья светлота с карточками не сверена,
 * разрешён собственный общий сдвиг: он не портит перевод и заодно показывает, насколько снимок темнее книги.
 */
export function fitTranslate(from: readonly Pair[]): { translate: Translate; shifts: Map<Shot, Lab> } {
  const free = [...new Set(from.map(({ shot }) => shot))].filter(({ anchored }) => !anchored);
  const own = features([50, 0, 0]).length;
  const rows = from.map((pair) => [...features(pair.file), ...free.map((shot) => (shot === pair.shot ? (100 - pair.file[0]) / 50 : 0))]);
  const weights = from.map(({ shot }) => 20 / from.filter((other) => other.shot.page === shot.page).length);
  const size = own + free.length;
  const left = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => rows.reduce((sum, row, k) => sum + weights[k] * row[i] * row[j], i === j ? (i < own ? RIDGE : 0.01) : 0)),
  );
  /** Поправки по L, a и b отдельно. */
  const solution = [0, 1, 2].map((c) => {
    const right = left.map((_, i) => rows.reduce((sum, row, k) => sum + weights[k] * row[i] * (from[k].measured[c] - from[k].file[c]), 0));
    const found = solveLinear(left, right);
    if (!found) throw new Error('Перевод цвета не подобрался');
    return found;
  });
  const translate: Translate = (lab) => {
    const row = features(lab);
    return lab.map((value, c) => value + row.reduce((sum, x, i) => sum + x * solution[c][i], 0)) as Lab;
  };
  return { translate, shifts: new Map(free.map((shot, i) => [shot, solution.map((part) => part[own + i]) as Lab])) };
}

export const { translate, shifts } = fitTranslate(pairs);

/** Проверка на отложенных страницах: перевод подобран без страницы, а предсказан для неё. */
export const heldOut = [...new Set(mainPairs.map(({ shot }) => shot.page))].flatMap((page) => {
  const { translate: blind } = fitTranslate(pairs.filter(({ shot }) => shot.page !== page));
  return mainPairs.filter(({ shot }) => shot.page === page).map((pair) => ({ pair, predicted: blind(pair.file), deltaE: deltaE2000(blind(pair.file), pair.measured) }));
});

/* ---------- Вся книга ---------- */

export interface BookColor {
  page: number;
  symbol: string;
  /** Цвет на бумаге, в шкале маркеров. На снятых страницах — среднее из перевода и фото: ошибки у них разные. */
  lab: Lab;
  /** Цвет в файле и на фото: по ним цвет пересчитывается с другим переводом. */
  file: Lab;
  photo: Lab | null;
  /** Номер краски: у одинаковых красок на разных страницах он один. */
  ink: number;
}
const middle = (labs: readonly Lab[]): Lab => [0, 1, 2].map((c) => labs.reduce((sum, lab) => sum + lab[c], 0) / labs.length) as Lab;
/** Цвет с фото без общего сдвига этого снимка. Страница 6 снята трижды: берётся среднее. */
function photoOf(page: number, symbol: string): Lab | null {
  const found = pairs.filter((pair) => pair.shot.page === page && pair.symbol === symbol);
  if (!found.length) return null;
  return middle(found.map(({ shot, file, measured }) => measured.map((value, c) => value - ((shifts.get(shot)?.[c] ?? 0) * (100 - file[0])) / 50) as Lab));
}
export const onPaper = ({ file, photo }: Pick<BookColor, 'file' | 'photo'>, by: Translate = translate): Lab => (photo ? middle([by(file), photo]) : by(file));

const inks = new Map<string, number>();
export const book: { page: number; landscape: boolean; colors: BookColor[] }[] = bookFile.pages.map(({ page, landscape, colors }) => ({
  page,
  landscape,
  colors: colors.map(({ symbol, lab: file, cmyk }) => {
    const photo = photoOf(page, symbol);
    const key = cmyk.join();
    if (!inks.has(key)) inks.set(key, inks.size);
    return { page, symbol, lab: onPaper({ file, photo }), file, photo, ink: inks.get(key) ?? 0 };
  }),
}));
export const inkCount = inks.size;
