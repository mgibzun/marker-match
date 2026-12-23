/** Предложение загрузить готовый набор с сайта на экране «Набор». Само сличение и слияние — в src/storage/ready.ts. */
import { refresh } from '../../app/router.ts';
import { applyReady, readyState, settleReady } from '../../storage/ready.ts';
import type { ReadyState } from '../../storage/ready.ts';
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
  const [add, renew, own] = [difference.add.length, difference.renew.length, difference.own.length];
  const useful = add + renew > 0;
  const later = async (): Promise<void> => {
    try {
      await settleReady(stamp);
      await refresh();
    } catch (error) {
      oops('Не получилось сохранить.', error);
    }
  };
  const replace = own > 0 && button(useful ? 'Загрузить и заменить мои цвета' : 'Заменить мои цвета готовыми', () => replaceOwn(add + renew, own));
  return h(
    'section',
    { class: 'summary' },
    h('strong', null, updated && !settled ? 'Готовый набор обновился' : 'Есть готовый набор'),
    h('p', null, `В нём уже измерены цвета ${plural(total, 'маркера', 'маркеров', 'маркеров')}.`),
    add > 0 && h('p', null, `Добавится: ${markers(add)}.`),
    renew > 0 && h('p', null, `Заменится: ${markers(renew)} из прежнего готового набора.`),
    own > 0 && h('p', null, useful ? `Ещё ${markers(own)} вы измерили сами, ${own === 1 ? 'этот цвет останется вашим' : 'эти цвета останутся вашими'}.` : `Все они у вас уже есть, ${own} из них вы измерили сами.`),
    // Первой всегда идёт кнопка, после которой измеренное человеком остаётся на месте.
    h('div', { class: 'stack' }, useful ? [button('Загрузить готовый набор', () => load(false), true), replace, button('Не сейчас', later)] : [button('Оставить мои цвета', later, true), replace]),
  );
}

async function replaceOwn(others: number, own: number): Promise<void> {
  const yes = await ask({
    title: 'Заменить ваши цвета?',
    text: `Вы измерили сами: ${markers(own)}. Вместо этих цветов встанут готовые${others ? `, и загрузятся остальные: ${others}` : ''}. Вернуть свои цвета можно будет, только если измерить их заново.`,
    yes: 'Заменить мои цвета',
    no: 'Отмена',
    danger: true,
  });
  if (yes) await load(true);
}

async function load(withOwn: boolean): Promise<void> {
  try {
    const done = await applyReady(withOwn);
    if (!done) {
      toast('Готовый набор не скачался. Проверьте интернет и попробуйте ещё раз.');
      return;
    }
    const replaced = done.renew.length + (withOwn ? done.own.length : 0);
    toast(['Готовый набор загружен', done.add.length && `добавлено: ${done.add.length}`, replaced && `заменено: ${replaced}`].filter(Boolean).join(', '));
    await refresh();
  } catch (error) {
    oops('Не получилось загрузить готовый набор.', error);
  }
}
