/** Вкладка «Подбор»: назвать страницу по номеру или сфотографировать полоску. */
import { DEMO_PAGE } from '../../app/demo.ts';
import { go } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import { listPalettes, loadDraft, loadSet } from '../../storage/db.ts';
import { h } from '../../ui/dom.ts';
import { guideLink } from '../../ui/guide-link.ts';
import { icon } from '../../ui/icons.ts';
import { plural, when } from '../../ui/words.ts';
import { byNumber, noPalettes } from '../palettes/by-number.ts';
import { photoButtons, shootingTips } from '../photo/pick.ts';
import { openPhoto } from './check.ts';
import { colorStrip } from './strip.ts';

export async function matchScreen(): Promise<Screen> {
  const [set, draft, palettes] = await Promise.all([loadSet(), loadDraft(), listPalettes()]);
  const known = palettes.length > 0;
  const screen = { title: 'Подбор', tab: 'match' } as const;
  if (!set.markers.length) {
    return {
      ...screen,
      body: h(
        'section',
        { class: 'invite' },
        icon('markers'),
        h('h2', null, 'Сначала добавьте свои маркеры'),
        h(
          'p',
          null,
          'Приложение подбирает цвета по вашим раскрашенным карточкам-образцам. Сфотографируйте хотя бы одну карточку, и можно начинать.',
        ),
        h('button', { class: 'button primary big', type: 'button', on: { click: () => go('/markers') } }, 'Добавить маркеры'),
        guideLink(),
      ),
    };
  }
  return {
    ...screen,
    body: [
      // С палитрами съёмка почти не нужна, поэтому номер страницы стоит первым.
      known && byNumber(palettes),
      known && h('h2', null, 'Или по фото'),
      h('p', { class: 'lead' }, 'Сфотографируйте полоску с цветами на краю страницы. Приложение подскажет, каким маркером красить каждый значок.'),
      photoButtons({
        second: known,
        cameraLabel: 'Сфотографировать полоску с цветами',
        sample: { url: DEMO_PAGE, label: 'Взять образец страницы' },
        onPhoto: openPhoto,
      }),
      h(
        'a',
        { class: 'card-link', href: '#/match/reference/new' },
        icon('image'),
        h(
          'span',
          { class: 'grow' },
          h('strong', null, 'Сфотографировать цветной образец'),
          h('span', { class: 'hint' }, 'Готовая картинка этой страницы, обычно в конце книги. Покажем заранее, как получится вашими маркерами.'),
        ),
        icon('next'),
      ),
      !known && noPalettes(),
      draft &&
        h(
          'section',
          { class: 'block' },
          h('h2', null, 'Последний подбор, не сохранён'),
          h(
            'a',
            { class: 'card-link', href: '#/match/result' },
            h(
              'span',
              { class: 'grow' },
              h('strong', null, draft.fromBook && `Страница ${draft.fromBook.page}, `, plural(draft.legend.length, 'цвет', 'цвета', 'цветов')),
              h('span', { class: 'hint' }, when(draft.createdAt)),
              colorStrip(draft.legend),
            ),
            icon('next'),
          ),
        ),
      shootingTips('Полоска занимает почти весь кадр, остальная страница не нужна'),
      guideLink(),
    ],
  };
}
