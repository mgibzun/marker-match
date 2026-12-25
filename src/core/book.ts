/** Файл палитр книги (ТЗ 14.2): разбор и запись. Что в палитрах значат поля — в types.ts. */
import type { BookFileError, BookPage, BookPalettes, LegendColor } from './types.ts';

const FORMAT = 'marker-match-book';
const VERSION = 1;
const ID = /^[a-z0-9-]+$/;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => Number.isFinite(value);
/** Одни пробелы на экране не видны, поэтому это тоже пустая строка. */
const isFilled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

export function parseBookPalettes(value: unknown): { book: BookPalettes } | { error: BookFileError } {
  if (!isObject(value) || value.format !== FORMAT) return { error: 'not-book' };
  const { version, id, title } = value;
  // Сначала версия: в файле новее остальное может быть устроено иначе, и это не порча.
  if (typeof version === 'number' && version > VERSION) return { error: 'newer-version' };
  const pages = readList(value.pages, readPage, ({ page }) => page);
  if (version !== VERSION || typeof id !== 'string' || !ID.test(id) || !isFilled(title) || !pages) return { error: 'broken' };
  return { book: { id, title, pages: pages.sort((a, b) => a.page - b.page) } };
}

/** Непустой список без повторов. null — если это не так или хотя бы один элемент испорчен. */
function readList<T>(value: unknown, read: (item: unknown) => T | null, keyOf: (item: T) => unknown): T[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  const items: T[] = [];
  for (const raw of value) {
    const item = read(raw);
    if (!item) return null;
    items.push(item);
  }
  return new Set(items.map(keyOf)).size === items.length ? items : null;
}

function readPage(value: unknown): BookPage | null {
  if (!isObject(value)) return null;
  const { page } = value;
  const colors = readList(value.colors, readColor, ({ symbol }) => symbol);
  return isNumber(page) && Number.isSafeInteger(page) && page > 0 && colors ? { page, colors } : null;
}

function readColor(value: unknown): LegendColor | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [symbol, l, a, b] = value as unknown[];
  return isFilled(symbol) && isNumber(l) && isNumber(a) && isNumber(b) ? { symbol, lab: [l, a, b] } : null;
}

export function bookPalettesFile({ id, title, pages }: BookPalettes): unknown {
  return {
    format: FORMAT,
    version: VERSION,
    id,
    title,
    pages: pages.map(({ page, colors }) => ({ page, colors: colors.map(({ symbol, lab }) => [symbol, ...lab.map(round)]) })),
  };
}

/** До 0,1. Прибавленный ноль превращает −0 в 0: в JSON они неотличимы. */
const round = (value: number): number => Math.round(value * 10) / 10 + 0;
