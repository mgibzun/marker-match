/** Раздел настроек «Палитры книг»: что загружено, загрузить, удалить (ТЗ FR-40). */
import { refresh } from '../../app/router.ts';
import type { BookPalettes } from '../../core/index.ts';
import { deletePalettes, listPalettes } from '../../storage/db.ts';
import { h } from '../../ui/dom.ts';
import { ask, oops, toast } from '../../ui/sheet.ts';
import { aboutPages, palettesButton } from './file.ts';

export async function palettesSection(): Promise<HTMLElement> {
  const palettes = await listPalettes();
  return h(
    'section',
    { class: 'block' },
    h('h2', null, 'Палитры книг'),
    h(
      'p',
      { class: 'hint' },
      'Файл с цветами страниц книги. Загрузите его один раз, и маркеры можно подбирать по номеру страницы, без съёмки. На сайте таких файлов нет: цвета — работа автора книги.',
    ),
    palettes.length > 0 &&
      h(
        'ul',
        { class: 'cards' },
        palettes.map((book) =>
          h(
            'li',
            { class: 'card-link' },
            h('div', { class: 'grow' }, h('strong', null, book.title), h('span', { class: 'hint' }, aboutPages(book))),
            h('button', { class: 'link danger-text', type: 'button', 'aria-label': `Удалить палитры «${book.title}»`, on: { click: () => void remove(book) } }, 'Удалить'),
          ),
        ),
      ),
    palettesButton({ onLoaded: refresh }),
  );
}

async function remove({ id, title }: BookPalettes): Promise<void> {
  const yes = await ask({
    title: 'Удалить палитры?',
    text: `Подобрать маркеры для «${title}» по номеру страницы не получится, пока вы не загрузите файл снова. Страницы, сохранённые в библиотеке, останутся.`,
    yes: 'Удалить',
    danger: true,
  });
  if (!yes) return;
  try {
    await deletePalettes(id);
    toast('Палитры удалены');
    await refresh();
  } catch (error) {
    oops('Не получилось удалить палитры.', error);
  }
}
