/** Предложение загрузить готовый набор с сайта на экране «Набор». Само сличение и слияние — в src/storage/ready.ts. */
import { refresh } from '../../app/router.ts';
import { applyReady, readyState, settleReady, taken } from '../../storage/ready.ts';
import type { ReadyChoice, ReadyState } from '../../storage/ready.ts';
import type { MarkerSet } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { ask, oops, toast } from '../../ui/sheet.ts';
import { plural } from '../../ui/words.ts';

const markers = (n: number): string => plural(n, 'маркер', 'маркера', 'маркеров');

export interface ReadyOffer {
  /** Место для самого предложения, вверху экрана. */
  offer: HTMLElement;
  /** Место для ссылки внизу: о предложении уже решили, но вернуться к нему можно. */
  link: HTMLElement;
}

export function readyOffer(set: MarkerSet): ReadyOffer {
  const places: ReadyOffer = { offer: h('div', { class: 'ready' }), link: h('div', { class: 'ready' }) };
  // Экран не ждёт: в первый раз файл набора может качаться несколько секунд.
  void readyState(set)
    .then((state) => {
      if (!state) return;
      const open = (): void => {
        fill(places.link);
        fill(places.offer, card(state));
      };
      if (!state.settled) open();
      else {
        const show = (): void => {
          open();
          places.offer.scrollIntoView({ block: 'center' });
        };
        fill(places.link, h('button', { class: 'link', type: 'button', on: { click: show } }, 'Сравнить с готовым набором'));
      }
    })
    .catch((error: unknown) => console.warn('Не получилось сравнить с готовым набором', error));
  return places;
}

const button = (label: string, run: () => Promise<void>, primary = false): HTMLElement =>
  h('button', { class: primary ? 'button primary' : 'button', type: 'button', on: { click: () => void run() } }, label);

function card({ difference, stamp, total, settled, updated }: ReadyState): HTMLElement {
  const { wrong } = difference;
  const [add, renew, untoned, own] = [difference.add.length, difference.renew.length, difference.untoned.length, difference.own.length];
  const useful = add + renew + wrong.length;
  const later = async (): Promise<void> => {
    try {
      await settleReady(stamp);
      await refresh();
    } catch (error) {
      oops('Не получилось сохранить.', error);
    }
  };
  // Первой всегда идёт кнопка, после которой точные измерения человека остаются на месте.
  const leave = button('Оставить мои цвета', later, !untoned);
  const buttons =
    useful + untoned > 0
      ? [
          button('Загрузить готовый набор', () => load('accurate'), true),
          untoned > 0 && (useful > 0 ? button('Загрузить, но мои цвета оставить', () => load('keep')) : leave),
          own > 0 && button('Загрузить и заменить все мои цвета', () => replaceOwn(useful, untoned, own)),
          useful > 0 && button('Не сейчас', later),
        ]
      : [leave, button('Заменить мои цвета готовыми', () => replaceOwn(0, 0, own))];
  return h(
    'section',
    { class: 'summary' },
    h('strong', null, !add && !renew && wrong.length + untoned > 0 ? 'Часть ваших цветов лучше заменить' : updated && !settled ? 'Готовый набор обновился' : 'Есть готовый набор'),
    h('p', null, `В готовом наборе измерены цвета ${plural(total, 'маркера', 'маркеров', 'маркеров')}.`),
    add > 0 && h('p', null, `Добавится: ${markers(add)}.`),
    renew > 0 && h('p', null, `Заменится: ${markers(renew)} из прежнего готового набора.`),
    wrong.length > 0 &&
      h(
        'p',
        null,
        wrong.length === 1
          ? `Неверный цвет у маркера ${wrong[0]}: на карточке его образец закрашен другой краской. Он заменится готовым.`
          : `Неверный цвет у маркеров ${wrong.join(', ')}: на карточках их образцы закрашены другой краской. Они заменятся готовыми.`,
      ),
    untoned > 0 &&
      h('p', null, `Измерено вами без выравнивания светлоты: ${markers(untoned)}. Такие цвета бывают темнее или светлее настоящих. В готовом наборе они точнее, поэтому заменятся.`),
    own > 0 &&
      h(
        'p',
        null,
        useful + untoned > 0
          ? `${untoned ? 'С выравниванием светлоты вы измерили' : 'Ещё вы сами измерили'}: ${markers(own)}. ${own === 1 ? 'Этот цвет останется вашим' : 'Эти цвета останутся вашими'}.`
          : `Все они у вас уже есть, ${own} из них вы измерили сами.`,
      ),
    h('div', { class: 'stack' }, buttons),
  );
}

async function replaceOwn(useful: number, untoned: number, own: number): Promise<void> {
  const yes = await ask({
    title: 'Заменить ваши цвета?',
    text: `Вы измерили сами: ${markers(own + untoned)}. Вместо этих цветов встанут готовые${useful ? `, и загрузятся остальные: ${useful}` : ''}. Вернуть свои цвета можно будет, только если измерить их заново.`,
    yes: 'Заменить мои цвета',
    no: 'Отмена',
    danger: true,
  });
  if (yes) await load('all');
}

async function load(choice: ReadyChoice): Promise<void> {
  try {
    const done = await applyReady(choice);
    if (!done) {
      toast('Готовый набор не скачался. Проверьте интернет и попробуйте ещё раз.');
      return;
    }
    const replaced = taken(done, choice).length - done.add.length;
    toast(['Готовый набор загружен', done.add.length && `добавлено: ${done.add.length}`, replaced && `заменено: ${replaced}`].filter(Boolean).join(', '));
    await refresh();
  } catch (error) {
    oops('Не получилось загрузить готовый набор.', error);
  }
}
