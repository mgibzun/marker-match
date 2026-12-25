/**
 * Резервная копия: все данные одним JSON-файлом (ТЗ FR-22). Ключа в ней нет.
 * Тот же формат у набора, который поставляется с сайтом: public/data/marker-set.json.
 */
import { bookPalettesFile, parseBookPalettes } from '../core/index.ts';
import type { BookPalettes, Lab, QualityFlag, Rgb } from '../core/index.ts';
import { installSet, listBooks, listPages, listPalettes, loadReady, loadSet, replaceAll } from './db.ts';
import { unpackClasses } from './class-map.ts';
import { now } from './types.ts';
import type { Book, BookSource, CardLayout, CellColor, LegendItem, MarkerSet, PageResult, SmartMatch, StoredMarker, StoredPick, StoredReference } from './types.ts';

export const BACKUP_VERSION = 1;

export interface Backup {
  app: 'marker-match';
  version: number;
  exportedAt: string;
  set: MarkerSet;
  books: Book[];
  pages: PageResult[];
  /** Палитры книг. В файле «только набор» и в копиях прежних версий их нет. */
  palettes?: BookPalettes[];
}

/** Ошибка с текстом для пользователя. */
export class BackupError extends Error {}

export async function makeBackup(part: 'all' | 'set'): Promise<Backup> {
  const { bundled: _, ...set } = await loadSet();
  return {
    app: 'marker-match',
    version: BACKUP_VERSION,
    exportedAt: now(),
    set,
    books: part === 'all' ? await listBooks() : [],
    pages: part === 'all' ? await listPages() : [],
    palettes: part === 'all' ? await listPalettes() : undefined,
  };
}

/** Содержимое файла. Палитры лежат в нём в том же виде, что и в отдельном файле палитр (ТЗ 14.2). */
export const backupFile = (backup: Backup): string => JSON.stringify({ ...backup, palettes: backup.palettes?.map(bookPalettesFile) });

/** Есть ли в файле книги и страницы. Нет — библиотеку он не меняет. */
export const hasLibrary = ({ books, pages }: Backup): boolean => books.length > 0 || pages.length > 0;

export async function restoreBackup(backup: Backup): Promise<void> {
  // Набор стал другим, поэтому прежнее «не сейчас» о готовом наборе больше не действует.
  const ready = { marks: (await loadReady()).marks };
  if (hasLibrary(backup)) await replaceAll(backup, ready);
  else await installSet(backup.set, ready, backup.palettes);
}

export interface LibraryLoss {
  /** Страниц, которых в файле нет: они пропадут. */
  lost: number;
  /** Страниц, которые после этой копии менялись: они вернутся к прежнему виду. */
  reverted: number;
}

/** Что случится с сохранёнными страницами, если заменить библиотеку данными из файла. */
export async function libraryLoss(backup: Backup): Promise<LibraryLoss> {
  const inFile = new Map(backup.pages.map((item) => [item.id, item.updatedAt]));
  const saved = await listPages();
  return {
    lost: saved.filter(({ id }) => !inFile.has(id)).length,
    reverted: saved.filter(({ id, updatedAt }) => updatedAt > (inFile.get(id) ?? updatedAt)).length,
  };
}

/* ---------- Разбор файла: берём только то, что понимаем ---------- */

type Raw = Record<string, unknown>;

const bad = (what: string): never => {
  throw new BackupError(`Файл повреждён: ${what}.`);
};
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const object = (value: unknown, what: string): Raw => (isObject(value) ? value : bad(what));
const list = (value: unknown, what: string): unknown[] => (Array.isArray(value) ? value : bad(what));
const text = (value: unknown, what: string): string => (typeof value === 'string' ? value : bad(what));
const num = (value: unknown, what: string): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : bad(what);
const count = (value: unknown, what: string): number => {
  const n = num(value, what);
  return Number.isInteger(n) && n >= 0 ? n : bad(what);
};
const optionalText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

function triple(value: unknown, what: string): [number, number, number] {
  const items = list(value, what);
  if (items.length !== 3) bad(what);
  return [num(items[0], what), num(items[1], what), num(items[2], what)];
}
const lab = (value: unknown): Lab => triple(value, 'цвет');
const rgb = (value: unknown): Rgb => triple(value, 'цвет').map((v) => Math.min(255, Math.max(0, Math.round(v)))) as Rgb;

function only<T extends string>(value: unknown, known: readonly T[]): T[] {
  return Array.isArray(value) ? known.filter((item) => value.includes(item)) : [];
}
const FLAGS: readonly QualityFlag[] = ['white-clipped', 'white-dark', 'white-cast', 'uneven', 'glare', 'unpainted'];

function marker(value: unknown): StoredMarker {
  const raw = object(value, 'маркер');
  const source = isObject(raw.source) ? raw.source : null;
  return {
    number: count(raw.number, 'номер маркера'),
    name: optionalText(raw.name),
    lab: lab(raw.lab),
    rgb: rgb(raw.rgb),
    enabled: raw.enabled !== false,
    measuredAt: text(raw.measuredAt, 'дата измерения'),
    source: source ? { cardId: text(source.cardId, 'карточка'), cell: count(source.cell, 'ячейка') } : undefined,
    quality: only(raw.quality, FLAGS),
    toned: raw.toned === true || undefined,
  };
}

function cellColor(value: unknown): CellColor {
  const raw = object(value, 'цвет образца');
  return { lab: lab(raw.lab), rgb: rgb(raw.rgb), flags: only(raw.flags, FLAGS), toned: raw.toned === true || undefined };
}

function card(value: unknown): CardLayout {
  const raw = object(value, 'карточка');
  const [rows, cols] = [count(raw.rows, 'карточка'), count(raw.cols, 'карточка')];
  const cells = list(raw.cells, 'карточка').map((cell) => (cell === null ? null : count(cell, 'номер маркера')));
  const colors = Array.isArray(raw.colors) ? raw.colors.map(cellColor) : undefined;
  if (rows * cols !== cells.length || (colors && colors.length !== cells.length)) bad('размер карточки');
  return {
    id: text(raw.id, 'карточка'),
    title: text(raw.title, 'карточка'),
    rows,
    cols,
    cells,
    names: Array.isArray(raw.names) ? cells.map((_, i) => optionalText((raw.names as unknown[])[i]) ?? null) : undefined,
    confirmed: raw.confirmed === true,
    colors,
    measuredAt: optionalText(raw.measuredAt),
  };
}

function markerSet(value: unknown): MarkerSet {
  const raw = object(value, 'набор маркеров');
  return {
    id: text(raw.id, 'набор маркеров'),
    name: text(raw.name, 'набор маркеров'),
    markers: list(raw.markers, 'маркеры').map(marker),
    cards: list(raw.cards, 'карточки').map(card),
    updatedAt: text(raw.updatedAt, 'дата набора'),
  };
}

const jpeg = (value: unknown): string | undefined => {
  const source = optionalText(value);
  return source?.startsWith('data:image/') ? source : undefined;
};

function pickList(value: unknown, size: number): StoredPick[] {
  const indexes = (items: unknown): number[] =>
    Array.isArray(items) ? items.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < size) : [];
  const picks = list(value, 'маркеры страницы').map((entry): StoredPick => {
    const pick = object(entry, 'маркер страницы');
    return {
      markerNumber: pick.markerNumber === null ? null : count(pick.markerNumber, 'номер маркера'),
      deltaE: pick.deltaE === null ? null : num(pick.deltaE, 'совпадение'),
      candidates: list(pick.candidates, 'запасные маркеры').map((candidate) => {
        const { markerNumber, deltaE } = object(candidate, 'запасной маркер');
        return { markerNumber: count(markerNumber, 'номер маркера'), deltaE: num(deltaE, 'совпадение') };
      }),
      locked: pick.locked === true,
      related: indexes(pick.related),
      similar: indexes(pick.similar),
      warnings: only(pick.warnings, ['no-close-match', 'similar-to-other', 'breaks-harmony'] as const),
    };
  });
  if (picks.length !== size) bad('код страницы');
  return picks;
}

/** Без образца страница остаётся рабочей, поэтому повреждённый образец просто пропускаем. */
function reference(value: unknown, size: number): StoredReference | undefined {
  if (!isObject(value)) return undefined;
  try {
    const [width, height, picture] = [count(value.width, 'образец'), count(value.height, 'образец'), jpeg(value.picture)];
    const classes = text(value.classes, 'образец');
    const colors = list(value.colors, 'образец').map((entry) => {
      const color = object(entry, 'образец');
      return { lab: lab(color.lab), rgb: rgb(color.rgb) };
    });
    const symbols = list(value.symbols, 'образец').map((i) => (i === null || count(i, 'образец') >= size ? null : (i as number)));
    const shares = list(value.shares, 'образец').map((share) => num(share, 'образец'));
    if (!picture || symbols.length !== colors.length || shares.length !== colors.length || width * height > 4e6 || !unpackClasses(classes, width, height)) return undefined;
    return { width, height, picture, classes, colors, symbols, shares, confident: value.confident !== false };
  } catch {
    return undefined;
  }
}

function smartMatch(value: unknown, size: number): SmartMatch | undefined {
  if (!isObject(value)) return undefined;
  try {
    const chosen = list(value.chosen, 'умный подбор').map((entry) => {
      const { markerNumber, reason } = object(entry, 'умный подбор');
      return { markerNumber: count(markerNumber, 'номер маркера'), reason: optionalText(reason) ?? '' };
    });
    if (chosen.length !== size) return undefined;
    return { shown: value.shown === true, other: pickList(value.other, size), chosen, note: optionalText(value.note) ?? null };
  } catch {
    return undefined;
  }
}

function bookSource(value: unknown): BookSource | undefined {
  if (!isObject(value)) return undefined;
  const { title, page: number } = value;
  return typeof title === 'string' && typeof number === 'number' ? { title, page: number } : undefined;
}

/** Палитры можно загрузить и отдельным файлом, поэтому из-за повреждённых остальное не отвергаем. */
function paletteList(value: unknown): BookPalettes[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    const read = parseBookPalettes(entry);
    return 'book' in read ? [read.book] : [];
  });
}

function page(value: unknown): PageResult {
  const raw = object(value, 'страница');
  const legend = list(raw.legend, 'цвета страницы').map((entry): LegendItem => {
    const item = object(entry, 'цвет страницы');
    return { symbol: text(item.symbol, 'значок'), lab: lab(item.lab), rgb: rgb(item.rgb), quality: only(item.quality, FLAGS) };
  });
  const picks = pickList(raw.picks, legend.length);
  return {
    id: text(raw.id, 'страница'),
    bookId: text(raw.bookId, 'книга страницы'),
    page: text(raw.page, 'номер страницы'),
    createdAt: text(raw.createdAt, 'дата страницы'),
    updatedAt: text(raw.updatedAt, 'дата страницы'),
    legend,
    mode: only([raw.mode], ['harmony', 'unique', 'nearest'] as const)[0] ?? 'harmony',
    picks,
    palette: Object.fromEntries(Object.entries(object(raw.palette, 'цвета маркеров')).map(([n, color]) => [n, rgb(color)])),
    thumbnail: jpeg(raw.thumbnail),
    reference: reference(raw.reference, legend.length),
    smart: smartMatch(raw.smart, legend.length),
    fromBook: bookSource(raw.fromBook),
  };
}

export function parseBackup(source: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new BackupError('Это не файл с данными приложения.');
  }
  if (!isObject(raw) || raw.app !== 'marker-match') throw new BackupError('Это не файл с данными приложения.');
  const version = count(raw.version, 'версия');
  if (version > BACKUP_VERSION) {
    throw new BackupError('Файл сделан в более новой версии приложения. Обновите страницу и попробуйте снова.');
  }
  const books = list(raw.books, 'книги').map((entry): Book => {
    const book = object(entry, 'книга');
    return { id: text(book.id, 'книга'), title: text(book.title, 'книга'), createdAt: text(book.createdAt, 'дата книги') };
  });
  const known = new Set(books.map((book) => book.id));
  return {
    app: 'marker-match',
    version,
    exportedAt: text(raw.exportedAt, 'дата файла'),
    set: markerSet(raw.set),
    books,
    pages: list(raw.pages, 'страницы').map(page).filter((item) => known.has(item.bookId)),
    palettes: paletteList(raw.palettes),
  };
}
