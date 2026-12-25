/** Вопрос «куда сохранить»: книга и номер страницы. */
import { listBooks, listPages, savePage } from '../../storage/db.ts';
import { loadSettings, saveSettings } from '../../storage/settings.ts';
import { newId, now } from '../../storage/types.ts';
import type { Book, PageCode, PageResult } from '../../storage/types.ts';
import { h } from '../../ui/dom.ts';
import { ask, oops, sheet } from '../../ui/sheet.ts';

interface Place {
  book: Book;
  page: string;
}

/** Известное заранее. title — книга без bookId: ищем её по названию, а если такой нет, предлагаем завести. */
interface Initial {
  bookId?: string;
  title?: string;
  page?: string;
}

const sameTitle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

function askPlace(books: Book[], initial: Initial): Promise<Place | undefined> {
  const NEW = 'new';
  return sheet<Place>({ title: 'Куда сохранить', place: 'top' }, (close) => {
    const wanted = books.find(({ id, title: name }) => (initial.title === undefined ? id === initial.bookId : sameTitle(name, initial.title)));
    let chosen = wanted?.id ?? (initial.title === undefined ? books[0]?.id : undefined) ?? NEW;
    // Всё уже заполнено: клавиатура не нужна, остаётся нажать «Сохранить».
    const ready = initial.title !== undefined && initial.page !== undefined;
    const title = h('input', {
      type: 'text',
      autofocus: !ready && chosen === NEW,
      maxlength: '80',
      autocomplete: 'off',
      enterkeyhint: 'next',
      placeholder: 'Например, Princesses',
      value: initial.title ?? '',
    });
    const page = h('input', {
      type: 'text',
      autofocus: !ready && chosen !== NEW,
      maxlength: '20',
      autocomplete: 'off',
      inputmode: 'numeric',
      enterkeyhint: 'done',
      placeholder: 'Например, 5',
      value: initial.page ?? '',
    });
    const titleField = h('label', { class: 'field', hidden: chosen !== NEW }, h('span', null, 'Название новой книги'), title);
    const problem = h('p', { class: 'problem', role: 'alert' });
    const option = (id: string, label: string): HTMLElement =>
      h(
        'label',
        { class: 'choice' },
        h('input', {
          type: 'radio',
          name: 'book',
          checked: id === chosen,
          on: {
            change: () => {
              chosen = id;
              titleField.hidden = id !== NEW;
              if (id === NEW) title.focus();
            },
          },
        }),
        h('span', null, label),
      );
    const submit = (): void => {
      const name = title.value.trim();
      const number = page.value.trim();
      const same = books.find((book) => sameTitle(book.title, name));
      const book = chosen === NEW ? (same ?? { id: newId(), title: name, createdAt: now() }) : books.find(({ id }) => id === chosen);
      if (!book?.title) {
        problem.textContent = 'Напишите название книги';
        title.focus();
      } else if (!number) {
        problem.textContent = 'Напишите номер страницы';
        page.focus();
      } else {
        close({ book, page: number });
      }
    };
    return h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        on: {
          submit: (event) => {
            event.preventDefault();
            submit();
          },
        },
      },
      books.length > 0 &&
        h('fieldset', { class: 'choices' }, h('legend', null, 'Книга'), books.map(({ id, title: name }) => option(id, name)), option(NEW, 'Новая книга')),
      titleField,
      h('label', { class: 'field' }, h('span', null, 'Страница'), page),
      problem,
      h('button', { class: 'button primary', type: 'submit' }, 'Сохранить'),
    );
  });
}

/** Сохранить код страницы. Для уже сохранённой страницы — сменить книгу или номер. */
export async function savePageAs(code: PageCode, existing?: PageResult): Promise<PageResult | undefined> {
  try {
    const [books, pages] = await Promise.all([listBooks(), listPages()]);
    const { fromBook } = code;
    const place = await askPlace(
      books,
      existing ?? (fromBook ? { title: fromBook.title, page: String(fromBook.page) } : { bookId: loadSettings().lastBookId }),
    );
    if (!place) return undefined;
    const twin = pages.find((page) => page.bookId === place.book.id && page.page === place.page && page.id !== existing?.id);
    if (twin) {
      const replace = await ask({
        title: 'Такая страница уже есть',
        text: `Страница ${place.page} книги «${place.book.title}» уже сохранена. Заменить её новым подбором?`,
        yes: 'Заменить',
      });
      if (!replace) return undefined;
    }
    const { legend, mode, picks, palette, thumbnail, reference, smart } = code;
    const page: PageResult = {
      id: existing?.id ?? twin?.id ?? newId(),
      bookId: place.book.id,
      page: place.page,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
      legend,
      mode,
      picks,
      palette,
      thumbnail,
      reference,
      smart,
      fromBook,
    };
    await savePage(page, place.book, existing && twin ? twin.id : undefined);
    saveSettings({ lastBookId: place.book.id });
    return page;
  } catch (error) {
    oops('Не получилось сохранить. Проверьте, есть ли на телефоне свободное место.', error);
    return undefined;
  }
}
