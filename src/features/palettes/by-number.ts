/** «Страница по номеру» на вкладке «Подбор»: цвета берутся из файла палитр, снимать ничего не нужно (ТЗ FR-39). */
import { go } from '../../app/router.ts';
import { labToSrgb } from '../../core/index.ts';
import type { BookPage, BookPalettes } from '../../core/index.ts';
import { loadDraft, loadSet, saveDraft } from '../../storage/db.ts';
import { loadSettings, saveSettings } from '../../storage/settings.ts';
import { now } from '../../storage/types.ts';
import type { Draft } from '../../storage/types.ts';
import { h } from '../../ui/dom.ts';
import { busy, oops, toast } from '../../ui/sheet.ts';
import { ranges } from '../../ui/words.ts';
import { DEFAULT_MODE, matchCode } from '../match/matching.ts';
import { palettesButton } from './file.ts';

const pagesOf = ({ pages }: BookPalettes): string => `${pages.length > 1 ? 'страницы' : 'страница'} ${ranges(pages.map(({ page }) => page))}`;

/** Палитр ещё нет: что это такое и как их загрузить. */
export const noPalettes = (): HTMLElement =>
  h(
    'section',
    { class: 'block' },
    h('h2', null, 'Страница по номеру'),
    h(
      'p',
      { class: 'hint' },
      'Если у вас есть файл с цветами страниц книги, фотографировать не нужно: напишите номер страницы, и маркеры подберутся сразу. Файл загружается один раз и остаётся на телефоне. На сайте его нет: эти цвета — работа автора книги.',
    ),
    palettesButton({ onLoaded: () => go('/match') }),
  );

/** Номер и одна кнопка. palettes — не пустой список. */
export function byNumber(palettes: BookPalettes[]): HTMLElement {
  const last = loadSettings().lastPalettesId;
  let book = palettes.find(({ id }) => id === last) ?? palettes[0];
  const problem = h('p', { class: 'problem', role: 'alert' });
  const have = h('p', { class: 'hint' });
  const input = h('input', {
    type: 'text',
    class: 'page-number',
    inputmode: 'numeric',
    autocomplete: 'off',
    maxlength: '4',
    enterkeyhint: 'go',
    'aria-label': 'Номер страницы',
    placeholder: '№',
    on: { input: () => (problem.textContent = '') },
  });
  const showBook = (): void => {
    problem.textContent = '';
    have.textContent = palettes.length > 1 ? `В файле ${pagesOf(book)}.` : `«${book.title}», ${pagesOf(book)}.`;
  };
  const refuse = (text: string): void => {
    problem.textContent = text;
    input.focus();
    input.select();
  };
  const submit = (): void => {
    const typed = input.value.trim();
    if (!typed) return refuse('Напишите номер страницы.');
    if (!/^\d+$/.test(typed)) return refuse('Напишите номер цифрами.');
    const page = book.pages.find((item) => item.page === Number(typed));
    if (!page) return refuse(`Страницы ${Number(typed)} в файле нет. Есть ${pagesOf(book)}.`);
    // Клавиатура не должна закрывать готовый код.
    input.blur();
    void matchPage(book, page);
  };
  showBook();
  const choice =
    palettes.length > 1 &&
    h(
      'select',
      {
        'aria-label': 'Книга',
        on: {
          change: (event) => {
            book = palettes[(event.target as HTMLSelectElement).selectedIndex];
            showBook();
          },
        },
      },
      palettes.map(({ id, title }) => h('option', { value: id, selected: id === book.id }, title)),
    );
  return h(
    'form',
    {
      class: 'summary by-number',
      novalidate: true,
      on: {
        submit: (event) => {
          event.preventDefault();
          submit();
        },
      },
    },
    h('h2', null, 'Страница по номеру'),
    choice,
    have,
    h('div', { class: 'by-number-row' }, input, h('button', { class: 'button primary', type: 'submit' }, 'Подобрать маркеры')),
    problem,
  );
}

async function matchPage({ id, title }: BookPalettes, { page, colors }: BookPage): Promise<void> {
  try {
    const [{ markers }, before] = await Promise.all([loadSet(), loadDraft()]);
    const legend = colors.map(({ symbol, lab }) => ({ symbol, lab, rgb: labToSrgb(lab) }));
    const code = await busy('Подбираю маркеры…', () => matchCode({ legend, markers, mode: DEFAULT_MODE }));
    await saveDraft({ ...code, fromBook: { title, page }, createdAt: now() });
    saveSettings({ lastPalettesId: id });
    go('/match/result');
    if (before && hasOwnWork(before)) offerBack(before);
  } catch (error) {
    oops('Не получилось подобрать маркеры. Попробуйте ещё раз.', error);
  }
}

/** В прежнем подборе есть то, чего одним номером не вернуть: снимок, образец или свой выбор маркера. */
const hasOwnWork = ({ fromBook, reference, picks }: Draft): boolean => !fromBook || reference !== undefined || picks.some(({ locked }) => locked);

function offerBack(before: Draft): void {
  toast('Прежний подбор не был сохранён, этот встал на его место', {
    label: 'Вернуть',
    run: () => {
      saveDraft(before)
        .then(() => go('/match/result'))
        .catch((error: unknown) => oops('Не получилось вернуть прежний подбор.', error));
    },
  });
}
