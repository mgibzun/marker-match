/** Библиотека: книги → страницы → сохранённый код. */
import { goBack, refresh } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import { deleteBook, deletePage, getPage, listBooks, listPages, saveBook, savePage } from '../../storage/db.ts';
import { now } from '../../storage/types.ts';
import type { Book, PageCode, PageResult } from '../../storage/types.ts';
import { h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { ask, menu, oops, sheet, toast } from '../../ui/sheet.ts';
import { plural, when } from '../../ui/words.ts';
import { codeScreen } from '../match/result.ts';
import { colorStrip } from '../match/strip.ts';
import { savePageAs } from './save.ts';

const pagesWord = (n: number): string => plural(n, 'страница', 'страницы', 'страниц');

export async function libraryScreen(): Promise<Screen> {
  const [books, pages] = await Promise.all([listBooks(), listPages()]);
  return {
    title: 'Библиотека',
    tab: 'library',
    body: books.length
      ? h(
          'ul',
          { class: 'cards' },
          books.map((book) => {
            const own = pages.filter(({ bookId }) => bookId === book.id);
            return h(
              'li',
              null,
              h(
                'a',
                { class: 'card-link', href: `#/library/book/${book.id}` },
                h(
                  'span',
                  { class: 'grow' },
                  h('strong', null, book.title),
                  h('span', { class: 'hint' }, own.length ? pagesWord(own.length) : 'пока пусто'),
                  own.slice(0, 3).map(({ legend }) => colorStrip(legend)),
                ),
                icon('next'),
              ),
            );
          }),
        )
      : h(
          'section',
          { class: 'invite' },
          icon('book'),
          h('h2', null, 'Здесь будут ваши страницы'),
          h('p', null, 'Подберите маркеры для страницы и нажмите «Сохранить». Код появится здесь, по книгам.'),
          h('a', { class: 'button primary', href: '#/match' }, 'Подобрать маркеры'),
        ),
  };
}

export async function bookScreen([id]: string[]): Promise<Screen | string> {
  const [books, pages] = await Promise.all([listBooks(), listPages()]);
  const book = books.find((item) => item.id === id);
  if (!book) return '/library';
  const own = pages.filter(({ bookId }) => bookId === id);
  const more = (): Promise<void> =>
    menu(book.title, [
      { label: 'Переименовать', run: () => void rename(book) },
      {
        label: 'Удалить книгу',
        danger: true,
        run: () => {
          void ask({
            title: 'Удалить книгу?',
            text: own.length
              ? `Вместе с «${book.title}» удалятся её страницы: ${own.length}. Вернуть их будет нельзя.`
              : `В «${book.title}» нет сохранённых страниц.`,
            yes: 'Удалить',
            danger: true,
          }).then(async (yes) => {
            if (!yes) return;
            await deleteBook(id);
            goBack('/library');
          });
        },
      },
    ]);
  return {
    title: book.title,
    tab: 'library',
    back: '/library',
    actions: h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Ещё', on: { click: () => void more() } }, icon('more')),
    body: own.length
      ? [
          h('a', { class: 'button', href: `#/library/missing/${id}` }, 'Каких цветов не хватает'),
          h('ul', { class: 'cards' }, own.map(pageLink)),
        ]
      : h('p', { class: 'lead' }, 'В этой книге пока нет сохранённых страниц.'),
  };
}

const pageLink = ({ id, page, updatedAt, legend }: PageResult): HTMLElement =>
  h(
    'li',
    null,
    h(
      'a',
      { class: 'card-link', href: `#/library/page/${id}` },
      h(
        'span',
        { class: 'grow' },
        h('strong', null, `Страница ${page}`),
        h('span', { class: 'hint' }, `${plural(legend.length, 'цвет', 'цвета', 'цветов')}, ${when(updatedAt)}`),
        colorStrip(legend),
      ),
      icon('next'),
    ),
  );

export async function pageScreen([id]: string[]): Promise<Screen | string> {
  const [page, books] = await Promise.all([getPage(id), listBooks()]);
  if (!page) return '/library';
  const book = books.find((item) => item.id === page.bookId);
  let latest = page;
  const parent = `/library/book/${page.bookId}`;
  return codeScreen({
    code: page,
    title: `${book?.title ?? 'Книга'}, ${page.page}`,
    tab: 'library',
    back: parent,
    id,
    jobId: id,
    save: async (code: PageCode) => {
      // Образец и умный подбор могли убрать: прежние не должны остаться под новым кодом.
      const { reference: _, smart: __, ...rest } = latest;
      latest = { ...rest, ...code, updatedAt: now() };
      await savePage(latest);
    },
    menu: [
      {
        label: 'Изменить книгу или страницу',
        run: () => {
          void savePageAs(latest, latest).then((saved) => {
            if (saved) void refresh();
          });
        },
      },
      {
        label: 'Удалить страницу',
        danger: true,
        run: () => {
          void ask({ title: 'Удалить страницу?', text: 'Подобранный код пропадёт. Вернуть его будет нельзя.', yes: 'Удалить', danger: true }).then(
            async (yes) => {
              if (!yes) return;
              await deletePage(id);
              toast('Страница удалена');
              goBack(parent);
            },
          );
        },
      },
    ],
  });
}

async function rename(book: Book): Promise<void> {
  const title = await sheet<string>({ title: 'Название книги', place: 'top' }, (close) => {
    const input = h('input', { type: 'text', autofocus: true, maxlength: '80', autocomplete: 'off', enterkeyhint: 'done', value: book.title, 'aria-label': 'Название книги' });
    return h(
      'form',
      {
        class: 'stack',
        on: {
          submit: (event) => {
            event.preventDefault();
            if (input.value.trim()) close(input.value.trim());
          },
        },
      },
      input,
      h('button', { class: 'button primary', type: 'submit' }, 'Готово'),
    );
  });
  if (!title) return;
  try {
    await saveBook({ ...book, title });
    await refresh();
  } catch (error) {
    oops('Не получилось переименовать.', error);
  }
}
