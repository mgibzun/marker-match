/**
 * Резервная копия: все данные одним JSON-файлом (ТЗ FR-22). Ключа в ней нет.
 * Тот же формат у набора, который поставляется с сайтом: public/data/marker-set.json.
 */
import type { Lab, QualityFlag, Rgb } from '../core/index.ts';
import { installBundledSet, listBooks, listPages, loadSet, replaceAll } from './db.ts';
import { now } from './types.ts';
import type { Book, CardLayout, CellColor, LegendItem, MarkerSet, PageResult, StoredMarker, StoredPick } from './types.ts';

export const BACKUP_VERSION = 1;

export interface Backup {
  app: 'marker-match';
  version: number;
  exportedAt: string;
  set: MarkerSet;
  books: Book[];
  pages: PageResult[];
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
  };
}

export const restoreBackup = (backup: Backup): Promise<void> => replaceAll(backup);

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
  };
}

function cellColor(value: unknown): CellColor {
  const raw = object(value, 'цвет образца');
  return { lab: lab(raw.lab), rgb: rgb(raw.rgb), flags: only(raw.flags, FLAGS) };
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

function page(value: unknown): PageResult {
  const raw = object(value, 'страница');
  const legend = list(raw.legend, 'цвета страницы').map((entry): LegendItem => {
    const item = object(entry, 'цвет страницы');
    return { symbol: text(item.symbol, 'значок'), lab: lab(item.lab), rgb: rgb(item.rgb), quality: only(item.quality, FLAGS) };
  });
  const indexes = (items: unknown): number[] =>
    Array.isArray(items) ? items.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < legend.length) : [];
  const picks = list(raw.picks, 'маркеры страницы').map((entry): StoredPick => {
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
  if (picks.length !== legend.length) bad('код страницы');
  const thumbnail = optionalText(raw.thumbnail);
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
    thumbnail: thumbnail?.startsWith('data:image/') ? thumbnail : undefined,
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
  };
}

/* ---------- Набор, который поставляется вместе с сайтом ---------- */

/**
 * Первый запуск получает готовый набор из data/marker-set.json, если он есть.
 * Новый файл на сайте заменяет прежний, только пока пользователь сам ничего не измерял и не менял.
 */
export async function installDefaultSet(): Promise<void> {
  const current = await loadSet();
  if (current.markers.length > 0 && !current.bundled) return;
  try {
    const response = await fetch('./data/marker-set.json', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const backup = parseBackup(await response.text());
    if (backup.set.markers.length > 0 && backup.exportedAt !== current.bundled) {
      await installBundledSet(backup.set, backup.exportedAt);
    }
  } catch (error) {
    // Нет сети или файл с ошибкой: приложение работает и без готового набора.
    console.warn('Готовый набор не загружен', error);
  }
}
