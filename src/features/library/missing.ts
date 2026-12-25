/** «Каких цветов не хватает»: цвета сохранённых страниц книги, для которых в наборе нет близкого маркера (ТЗ FR-35). */
import type { Screen } from '../../app/router.ts';
import type { MissingColor } from '../../core/index.ts';
import { listBooks, listPages, loadSet } from '../../storage/db.ts';
import { BROKEN_NUMBERS, NUMBER_MAX, NUMBER_MIN, SET_SIZE } from '../../storage/types.ts';
import type { MarkerSet, PageResult, StoredMarker } from '../../storage/types.ts';
import { h } from '../../ui/dom.ts';
import type { Child } from '../../ui/dom.ts';
import { css, gradeOf, plural } from '../../ui/words.ts';
import { engine } from '../photo/engine.ts';

/** Столько номеров ещё можно прочитать в строке. */
const NAME_ALL = 20;

export async function missingScreen([id]: string[]): Promise<Screen | string> {
  const [books, pages, set] = await Promise.all([listBooks(), listPages(), loadSet()]);
  const book = books.find((item) => item.id === id);
  if (!book) return '/library';
  const own = pages.filter(({ bookId }) => bookId === id);
  if (!own.length) return `/library/book/${id}`;
  const measured = set.markers.length > 0;
  const found = measured
    ? await engine.missingColors(
        own.map((page) => ({ pageId: page.id, colors: page.legend.map(({ symbol, lab }) => ({ symbol, lab })) })),
        set.markers.map(({ number, lab, enabled }) => ({ number, lab, enabled })),
      )
    : [];
  const byId = new Map(own.map((page) => [page.id, page]));
  const byNumber = new Map(set.markers.map((marker) => [marker.number, marker]));
  return {
    title: 'Каких цветов не хватает',
    tab: 'library',
    back: `/library/book/${id}`,
    body: [
      h(
        'p',
        { class: 'lead' },
        `Считаем только сохранённые страницы книги «${book.title}», сейчас их ${own.length}. Цвета других её страниц сюда не входят.`,
      ),
      unmeasured(set),
      measured &&
        (found.length
          ? [
              h('h2', null, `Нет близкого маркера: ${plural(found.length, 'цвет', 'цвета', 'цветов')}`),
              h('ul', { class: 'cards' }, found.map((color) => row(color, byId, byNumber))),
            ]
          : h('p', { class: 'summary' }, 'Для каждого цвета на этих страницах в вашем наборе есть близкий маркер.')),
    ],
  };
}

/** Неизмеренные маркеры уже куплены: их нужно докрасить на карточках, а не искать в магазине. Нерабочие сюда не входят. */
function unmeasured({ markers }: MarkerSet): Child {
  const have = new Set(markers.map(({ number }) => number));
  const left = Array.from({ length: NUMBER_MAX - NUMBER_MIN + 1 }, (_, i) => NUMBER_MIN + i).filter(
    (number) => !have.has(number) && !BROKEN_NUMBERS.includes(number),
  );
  if (!left.length) return null;
  const many = left.length > SET_SIZE / 2;
  return h(
    'div',
    { class: 'note' },
    h(
      'p',
      null,
      h('strong', null, `Ещё не измерено: ${plural(left.length, 'маркер', 'маркера', 'маркеров')} набора.`),
      left.length === 1
        ? ' Покупать его не нужно: закрасьте его образец на карточке и снимите.'
        : ' Покупать их не нужно: закрасьте их образцы на карточках и снимите.',
      ' Если образец уже закрашен, но на нём был блик, перефоткайте его.',
    ),
    left.length <= NAME_ALL && h('p', null, `${left.length === 1 ? 'Номер' : 'Номера'}: ${left.join(', ')}.`),
    many &&
      h(
        'p',
        null,
        have.size
          ? 'Измерено меньше половины набора, поэтому список ниже длиннее, чем нужно: часть цветов найдётся среди остальных маркеров.'
          : 'Список недостающих цветов появится, когда в наборе будет хотя бы одна снятая карточка.',
      ),
    h('a', { class: 'link', href: '#/markers' }, 'Открыть набор'),
  );
}

function row({ rgb, name, pageIds, nearest }: MissingColor, pages: ReadonlyMap<string, PageResult>, markers: ReadonlyMap<number, StoredMarker>): HTMLElement {
  const marker = nearest && markers.get(nearest.markerNumber);
  const where = pageIds.flatMap((id) => pages.get(id) ?? []).sort((a, b) => a.page.localeCompare(b.page, 'ru', { numeric: true }));
  return h(
    'li',
    { class: 'missing' },
    h('span', { class: 'swatch large', style: { background: css(rgb) }, 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'grow' },
      h('strong', null, name.charAt(0).toUpperCase() + name.slice(1)),
      h(
        'p',
        null,
        `Нужен на ${plural(where.length, 'странице', 'страницах', 'страницах')}: `,
        where.map(({ id, page }, i) => [i > 0 && ', ', h('a', { href: `#/library/page/${id}` }, page)]),
      ),
      marker
        ? h(
            'p',
            { class: 'hint nearest' },
            'Ближе всего ваш ',
            h('span', { class: 'dot', style: { background: css(marker.rgb) }, 'aria-hidden': 'true' }),
            h('strong', null, marker.number),
            `, совпадение ${gradeOf(nearest.deltaE).percent} %`,
          )
        : h('p', { class: 'hint' }, 'Похожего маркера в наборе нет.'),
    ),
  );
}
