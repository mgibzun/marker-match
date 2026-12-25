/** Файл палитр книги: выбрать, прочитать и записать на устройство (ТЗ FR-40). */
import { demoBook } from '../../app/demo-book.ts';
import { isDemo } from '../../app/demo.ts';
import { parseBookPalettes } from '../../core/index.ts';
import type { BookFileError, BookPalettes } from '../../core/index.ts';
import { listPalettes, savePalettes } from '../../storage/db.ts';
import { h } from '../../ui/dom.ts';
import { oops, toast } from '../../ui/sheet.ts';
import { plural, ranges } from '../../ui/words.ts';

/** Почему файл не подошёл. Фразы для человека. */
export const FILE_PROBLEMS: Record<BookFileError, string> = {
  'not-book': 'Это не файл палитр. Нужен файл с цветами страниц книги, его имя обычно начинается с «marker-match-book».',
  'newer-version': 'Файл сделан для более новой версии приложения. Закройте приложение, откройте его снова с интернетом и загрузите файл ещё раз.',
  broken: 'Файл палитр повреждён, цвета из него взять нельзя. Попросите прислать его заново или скачайте ещё раз.',
};

const parseJson = (source: string): unknown => {
  try {
    return JSON.parse(source);
  } catch {
    // Файл мог скачаться не до конца: разобрать его нельзя, но видно, чем он был.
    return source.includes('"marker-match-book"') ? { format: 'marker-match-book' } : undefined;
  }
};

export const readPalettes = (source: string): ReturnType<typeof parseBookPalettes> => parseBookPalettes(parseJson(source));

/** Вместо палитр выбрали другой файл приложения. null — нет, это что-то постороннее. */
function ownFile(source: string): string | null {
  const raw = parseJson(source) as { app?: unknown; books?: unknown; pages?: unknown } | null | undefined;
  if (raw?.app !== 'marker-match') return null;
  const filled = (value: unknown): boolean => Array.isArray(value) && value.length > 0;
  return filled(raw.books) || filled(raw.pages)
    ? 'Это копия данных приложения, а не файл палитр. Её загружают в настройках кнопкой «Загрузить из копии».'
    : 'Это файл с набором маркеров, а не с палитрами. Его загружают в настройках кнопкой «Загрузить из копии».';
}

/** «100 страниц: 1–100» */
export const aboutPages = ({ pages }: BookPalettes): string =>
  `${plural(pages.length, 'страница', 'страницы', 'страниц')}: ${ranges(pages.map(({ page }) => page))}`;

/** Записать палитры и сказать об этом. Прежние палитры этой же книги заменяются. */
export async function installPalettes(book: BookPalettes, before = ''): Promise<void> {
  const known = (await listPalettes()).some(({ id }) => id === book.id);
  await savePalettes(book);
  toast(`${before}${known ? 'Палитры обновлены' : 'Палитры загружены'}: «${book.title}», ${plural(book.pages.length, 'страница', 'страницы', 'страниц')}`);
}

/** Кнопка «Загрузить файл палитр». Если файл не подошёл, причина остаётся под кнопкой. */
export function palettesButton({ primary = false, onLoaded }: { primary?: boolean; onLoaded: () => void | Promise<void> }): HTMLElement {
  const problem = h('p', { class: 'problem', role: 'alert' });
  const install = async (book: BookPalettes): Promise<void> => {
    try {
      await installPalettes(book);
      await onLoaded();
    } catch (error) {
      oops('Не получилось записать палитры. Проверьте, есть ли на телефоне свободное место.', error);
    }
  };
  const open = async (chosen: File): Promise<void> => {
    problem.textContent = '';
    let source: string;
    try {
      source = await chosen.text();
    } catch (error) {
      oops('Не получилось прочитать файл.', error);
      return;
    }
    const read = readPalettes(source);
    if ('book' in read) await install(read.book);
    else problem.textContent = (read.error === 'not-book' && ownFile(source)) || FILE_PROBLEMS[read.error];
  };
  const file = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'visually-hidden',
    tabindex: '-1',
    'aria-hidden': 'true',
    'data-palettes': true,
    on: {
      change: () => {
        const chosen = file.files?.[0];
        // Сброс: тот же файл можно выбрать ещё раз.
        file.value = '';
        if (chosen) void open(chosen);
      },
    },
  });
  return h(
    'div',
    { class: 'stack' },
    file,
    h('button', { class: primary ? 'button primary' : 'button', type: 'button', on: { click: () => file.click() } }, 'Загрузить файл палитр'),
    isDemo && h('button', { class: 'button', type: 'button', on: { click: () => void install(demoBook()) } }, 'Взять выдуманную книгу'),
    problem,
  );
}
