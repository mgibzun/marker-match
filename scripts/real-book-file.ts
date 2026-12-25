/**
 * Файл палитр книги для загрузки в приложение (ТЗ, раздел 14). Запросов к API нет.
 * node scripts/real-book-file.ts → out/marker-match-book-disney-princesses.json
 *
 * Перед первым запуском: python -I scripts/book-palettes.py и python scripts/core-make-fixtures.py
 * Палитры — работа автора книги: файл остаётся в out/, в репозиторий и на сайт он не попадает.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { bookPalettesFile, deltaE2000, parseBookPalettes } from '../src/core/index.ts';
import { book } from './real-book.ts';
import { path } from './real-common.ts';

const FILE = 'out/marker-match-book-disney-princesses.json';

const content = bookPalettesFile({
  id: 'disney-princesses-mystery',
  title: 'Принцессы Disney',
  pages: book.map(({ page, colors }) => ({ page, colors: colors.map(({ symbol, lab }) => ({ symbol, lab })) })),
});
writeFileSync(path(FILE), JSON.stringify(content));

// Читаем с диска то же, что загрузит человек, и сверяем с исходными цветами.
const text = readFileSync(path(FILE), 'utf8');
const parsed = parseBookPalettes(JSON.parse(text));
if ('error' in parsed) throw new Error(`Записанный файл не разбирается: ${parsed.error}`);
const read = parsed.book.pages.flatMap(({ page, colors }) => colors.map((color) => ({ page, ...color })));
const source = book.flatMap(({ colors }) => colors);
if (read.length !== source.length || read.some(({ page, symbol }, i) => page !== source[i].page || symbol !== source[i].symbol)) {
  throw new Error('В записанном файле другие страницы или значки');
}
const drift = Math.max(...read.map(({ lab }, i) => deltaE2000(lab, source[i].lab)));

console.log(`${FILE}: «${parsed.book.title}», ${parsed.book.id}`);
console.log(`Страниц: ${parsed.book.pages.length}, цветов: ${read.length}, размер: ${(Buffer.byteLength(text) / 1024).toFixed(1)} КБ`);
console.log(`Округление сдвинуло цвета не больше чем на ${drift.toFixed(2)} ΔE`);
