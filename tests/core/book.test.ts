/** Файл палитр книги (ТЗ 14.2). Все палитры здесь выдуманные: настоящих в репозитории быть не должно. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookPalettesFile, parseBookPalettes } from '../../src/core/index.ts';
import type { BookPalettes, Lab } from '../../src/core/index.ts';
import { random } from './helpers.ts';

/** Верный файл. Каждый раз новый: тесты портят его как хотят. */
const file = () => ({
  format: 'marker-match-book' as unknown,
  version: 1 as unknown,
  id: 'example-book-2' as unknown,
  title: 'Пример' as unknown,
  pages: [
    { page: 1, colors: [['1', 52.3, 10.1, -4], ['2', 80, 2.5, 12.9]] },
    { page: 2, colors: [['a', 0, 0, 0]] },
  ] as unknown,
});
const withPages = (...pages: unknown[]) => ({ ...file(), pages });
const withColors = (...colors: unknown[]) => withPages({ page: 1, colors });
const viaJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test('палитры книги: верный файл разбирается', () => {
  assert.deepEqual(parseBookPalettes(viaJson(file())), {
    book: {
      id: 'example-book-2',
      title: 'Пример',
      pages: [
        { page: 1, colors: [{ symbol: '1', lab: [52.3, 10.1, -4] }, { symbol: '2', lab: [80, 2.5, 12.9] }] },
        { page: 2, colors: [{ symbol: 'a', lab: [0, 0, 0] }] },
      ],
    },
  });
});

test('палитры книги: страницы по возрастанию номера, цвета в порядке полоски, файл не меняется', () => {
  const colors = [['б', 1, 2, 3], ['а', 4, 5, 6]];
  const source = withPages(...[10, 9, 100, 1].map((page) => ({ page, colors })));
  const before = structuredClone(source);
  const parsed = parseBookPalettes(source);
  assert.ok('book' in parsed);
  assert.deepEqual(parsed.book.pages.map(({ page }) => page), [1, 9, 10, 100]);
  assert.deepEqual(parsed.book.pages[0].colors.map(({ symbol }) => symbol), ['б', 'а']);
  assert.deepEqual(source, before);
});

test('палитры книги: строчная и заглавная буква — разные значки', () => {
  const parsed = parseBookPalettes(withColors(['j', 1, 2, 3], ['J', 4, 5, 6]));
  assert.ok('book' in parsed);
  assert.deepEqual(parsed.book.pages[0].colors.map(({ symbol }) => symbol), ['j', 'J']);
});

test('палитры книги: незнакомые поля не мешают и в ответ не попадают', () => {
  const extra = { ...withPages({ page: 1, note: 'x', colors: [['1', 1, 2, 3]] }), author: 'x' };
  assert.deepEqual(parseBookPalettes(extra), { book: { id: 'example-book-2', title: 'Пример', pages: [{ page: 1, colors: [{ symbol: '1', lab: [1, 2, 3] }] }] } });
});

test('палитры книги: чужой файл — not-book', () => {
  const { format: _, ...unnamed } = file();
  const backup = { app: 'marker-match', version: 1, exportedAt: '2026-01-01T00:00:00.000Z', set: { markers: [], cards: [] }, books: [], pages: [] };
  const alien = [undefined, null, true, 0, NaN, '', 'marker-match-book', [], [file()], {}, () => 0, unnamed, backup, { ...file(), format: 'Marker-Match-Book' }, { ...file(), format: ['marker-match-book'] }];
  for (const value of alien) assert.deepEqual(parseBookPalettes(value), { error: 'not-book' }, String(value));
});

test('палитры книги: файл новее приложения — newer-version, даже если остальное непонятно', () => {
  for (const version of [2, 1.5, 100]) assert.deepEqual(parseBookPalettes({ ...file(), version }), { error: 'newer-version' });
  assert.deepEqual(parseBookPalettes({ format: 'marker-match-book', version: 2, palettes: 'устроены иначе' }), { error: 'newer-version' });
  // Чужой файл остаётся чужим при любой версии.
  assert.deepEqual(parseBookPalettes({ app: 'marker-match', version: 2 }), { error: 'not-book' });
});

test('палитры книги: испорченные данные — broken', () => {
  const good = ['1', 1, 2, 3];
  const cases: Record<string, unknown[]> = {
    версия: [undefined, null, 0, -1, 0.5, NaN, '1', '2'].map((version) => ({ ...file(), version })),
    id: [undefined, null, 5, '', ' ', 'Book', 'my book', 'my_book', 'книга', 'book\n', ['book']].map((id) => ({ ...file(), id })),
    название: [undefined, null, 5, '', ' \n'].map((title) => ({ ...file(), title })),
    'список страниц': [undefined, null, {}, 'x', [], [null], [[]], [5]].map((pages) => ({ ...file(), pages })),
    'номер страницы': [undefined, null, 0, -1, 1.5, NaN, Infinity, 1e300, '1'].map((page) => withPages({ page, colors: [good] })),
    'повтор страницы': [withPages({ page: 3, colors: [good] }, { page: 4, colors: [good] }, { page: 3, colors: [['2', 1, 2, 3]] })],
    'список цветов': [undefined, null, {}, 'x', []].map((colors) => withPages({ page: 1, colors })),
    'одна плохая страница из двух': [withPages({ page: 1, colors: [good] }, { page: 2, colors: [] })],
    'повтор значка': [withColors(good, ['2', 1, 2, 3], ['1', 4, 5, 6])],
    значок: [undefined, null, 1, '', ' ', ['1']].map((symbol) => withColors([symbol, 1, 2, 3])),
    'число в цвете': [undefined, null, '1', NaN, Infinity, -Infinity, [1]].flatMap((bad) => [withColors(['1', bad, 2, 3]), withColors(['1', 1, bad, 3]), withColors(['1', 1, 2, bad])]),
    'запись цвета': [null, 'x1234', {}, [], ['1', 1, 2], ['1', 1, 2, 3, 4], { symbol: '1', lab: [1, 2, 3] }].map((color) => withColors(good, color)),
  };
  for (const [what, values] of Object.entries(cases)) {
    values.forEach((value, i) => assert.deepEqual(parseBookPalettes(value), { error: 'broken' }, `${what}, случай ${i + 1}`));
  }
});

test('палитры книги: запись — кортежи с точностью 0,1, как в ТЗ', () => {
  const book: BookPalettes = {
    id: 'example-book',
    title: 'Пример',
    pages: [{ page: 7, colors: [{ symbol: '1', lab: [52.349, 10.05, -4.04] }, { symbol: 'J', lab: [99.96, -0.04, 0.1 + 0.2] }] }],
  };
  const before = structuredClone(book);
  assert.equal(
    JSON.stringify(bookPalettesFile(book)),
    '{"format":"marker-match-book","version":1,"id":"example-book","title":"Пример","pages":[{"page":7,"colors":[["1",52.3,10.1,-4],["J",100,0,0.3]]}]}',
  );
  assert.deepEqual(book, before);
});

test('палитры книги: запись и разбор дают ту же книгу с точностью до округления', () => {
  const next = random(14);
  const lab = (): Lab => [100 * next(), 200 * next() - 100, 200 * next() - 100];
  const book: BookPalettes = {
    id: 'random-book',
    title: 'Случайная',
    pages: Array.from({ length: 40 }, (_, i) => ({ page: 2 * i + 1, colors: [...'1234567890abcdJ'].map((symbol) => ({ symbol, lab: lab() })) })),
  };
  const written = bookPalettesFile(book);
  const parsed = parseBookPalettes(written);
  assert.ok('book' in parsed);
  // Файл на диске и файл в памяти читаются одинаково, а повторная запись ничего не меняет.
  assert.deepEqual(parseBookPalettes(viaJson(written)), parsed);
  assert.deepEqual(bookPalettesFile(parsed.book), written);

  const flat = ({ pages }: BookPalettes) => pages.flatMap(({ page, colors }) => colors.map(({ symbol, lab }) => ({ key: `${page} ${symbol}`, lab })));
  const [was, now] = [flat(book), flat(parsed.book)];
  assert.deepEqual([parsed.book.id, parsed.book.title, now.map(({ key }) => key)], [book.id, book.title, was.map(({ key }) => key)]);
  was.forEach(({ key, lab }, i) => lab.forEach((value, c) => assert.ok(Math.abs(value - now[i].lab[c]) <= 0.05 + 1e-9, key)));
});

test('палитры книги: разбор ничего не бросает, что бы ни испортилось', () => {
  const next = random(41);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
  const junk = [undefined, null, true, -1, 0, 1, 2, NaN, '', 'x', [], {}, [[]], [null], { page: 1 }];
  /** Копия, в которой одно случайное место на любой глубине заменено мусором. */
  const spoil = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null || next() < 0.15) return pick(junk);
    const copy = structuredClone(value) as Record<string, unknown>;
    const key = pick(Object.keys(copy));
    copy[key] = spoil(copy[key]);
    return copy;
  };
  const seen = new Set<string>();
  for (let i = 0; i < 3000; i++) {
    const parsed = parseBookPalettes(spoil(file()));
    seen.add('book' in parsed ? 'book' : parsed.error);
  }
  assert.deepEqual([...seen].sort(), ['book', 'broken', 'newer-version', 'not-book']);
});
