/** Вкладка «Набор»: сколько измерено, карточки, все маркеры. */
import { go, refresh } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import type { Lab } from '../../core/index.ts';
import { loadSet, saveSet } from '../../storage/db.ts';
import { readyNumbers } from '../../storage/ready.ts';
import { SET_SIZE } from '../../storage/types.ts';
import type { CardLayout, MarkerSet, StoredMarker } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { ask, sheet } from '../../ui/sheet.ts';
import { css, inkOn, plural, qualityNotes, when } from '../../ui/words.ts';
import { firstNumbers, toShoot } from './cards.ts';
import { readyOffer } from './ready-offer.ts';
import { findSpot, spotPicture } from './spots.ts';

type Order = 'number' | 'color';
let order: Order = 'number';

export async function markersScreen(): Promise<Screen> {
  const set = await loadSet();
  const count = set.markers.length;
  // Вместо нерабочего маркера могли купить и измерить новый.
  const total = Math.max(SET_SIZE, count);
  const { offer, link } = readyOffer(set);
  return {
    title: 'Набор',
    tab: 'markers',
    body: [
      h(
        'section',
        { class: 'progress' },
        h('p', null, h('strong', null, count), ` из ${total} маркеров измерено`),
        h('div', { class: 'bar' }, h('div', { style: { width: `${(100 * count) / total}%` } })),
      ),
      offer,
      count === 0 && h('p', { class: 'lead' }, 'Сфотографируйте свои раскрашенные карточки, по одной. Цвета маркеров приложение возьмёт прямо с них.'),
      count === 0 && isLooseSafari() && h('p', { class: 'note' }, 'Сначала добавьте приложение на экран «Домой»: кнопка «Поделиться», затем «На экран „Домой“». Там данные хранятся отдельно и надёжнее, чем во вкладке Safari.'),
      h(
        'section',
        { class: 'block' },
        h('h2', null, 'Карточки с образцами'),
        h('ul', { class: 'cards' }, set.cards.map((card) => cardLink(card, set))),
        h('button', { class: 'button', type: 'button', on: { click: () => go('/markers/shoot/new') } }, icon('plus'), 'Добавить карточку'),
      ),
      count > 0 && markersTable(set),
      link,
    ],
  };
}

/** iPhone, страница открыта в браузере, а не с домашнего экрана: у значка будет своё отдельное хранилище. */
const isLooseSafari = (): boolean => (navigator as { standalone?: boolean }).standalone === false;

function cardLink(card: CardLayout, set: MarkerSet): HTMLElement {
  const numbers = new Set<number | null>(set.markers.map(({ number }) => number));
  const known = card.cells.filter((number) => numbers.has(number)).length;
  const missed = toShoot(card, set).size;
  const state = card.measuredAt
    ? `${plural(known, 'маркер', 'маркера', 'маркеров')}, ${when(card.measuredAt)}${missed ? `. Не хватает: ${missed}` : ''}`
    : `Цвета ещё не сняты. Первый ряд: ${firstNumbers(card)}…`;
  return h(
    'li',
    null,
    h(
      'a',
      { class: 'card-link', href: `#/markers/${card.colors ? 'card' : 'shoot'}/${card.id}` },
      h(
        'span',
        { class: 'grow' },
        h('strong', null, card.title),
        h('span', { class: 'hint' }, state),
        card.colors && h('span', { class: 'strip', 'aria-hidden': 'true' }, card.colors.slice(0, card.cols).map(({ rgb }) => h('span', { style: { background: css(rgb) } }))),
      ),
      icon(card.colors ? 'next' : 'camera'),
    ),
  );
}

/* ---------- Все маркеры ---------- */

function markersTable(set: MarkerSet): HTMLElement {
  const grid = h('div', { class: 'markers' });
  const search = h('input', {
    type: 'search',
    inputmode: 'numeric',
    autocomplete: 'off',
    placeholder: 'Найти номер',
    'aria-label': 'Найти номер',
    on: { input: () => render() },
  });
  const tabs = h('div', { class: 'segments', role: 'group', 'aria-label': 'Порядок' });
  const render = (): void => {
    const query = search.value.trim();
    const shown = set.markers.filter(({ number }) => String(number).includes(query)).sort(order === 'number' ? byNumber : byColor);
    fill(
      tabs,
      (['number', 'color'] as const).map((item) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(item === order),
            on: {
              click: () => {
                order = item;
                render();
              },
            },
          },
          item === 'number' ? 'По номеру' : 'По цвету',
        ),
      ),
    );
    fill(
      grid,
      shown.map((marker) =>
        h(
          'button',
          {
            type: 'button',
            class: 'cell',
            style: { background: css(marker.rgb), color: inkOn(marker.rgb) },
            on: { click: () => void showMarker(marker, set) },
          },
          marker.number,
        ),
      ),
      !shown.length && h('p', { class: 'hint' }, 'Маркера с таким номером в наборе нет.'),
    );
  };
  render();
  return h(
    'section',
    { class: 'block' },
    h('h2', null, 'Все маркеры'),
    h('div', { class: 'tools' }, search, tabs),
    grid,
    h('button', { class: 'button', type: 'button', on: { click: () => void addOne() } }, icon('dropper'), 'Измерить один маркер по фото'),
  );
}

const byNumber = (a: StoredMarker, b: StoredMarker): number => a.number - b.number;

/** Сначала цветные по кругу оттенков, потом серые от светлых к тёмным. */
function byColor(a: StoredMarker, b: StoredMarker): number {
  const [p, q] = [hueStep(a.lab), hueStep(b.lab)];
  return p - q || b.lab[0] - a.lab[0];
}

const GREY = 99;
function hueStep([, a, b]: Lab): number {
  if (Math.hypot(a, b) < 9) return GREY;
  const degrees = (Math.atan2(b, a) * 180) / Math.PI;
  return Math.floor(((degrees + 375) % 360) / 20);
}

async function showMarker(marker: StoredMarker, set: MarkerSet): Promise<void> {
  const card = set.cards.find(({ id }) => id === marker.source?.cardId);
  const spot = findSpot(marker.number, marker.lab);
  const ready = (await readyNumbers(set)).has(marker.number);
  const from = ready ? `Из готового набора${marker.source ? '' : ', измерен отдельно от карточек'}` : (card?.title ?? 'Измерен отдельно от карточек');
  const answer = await sheet<'move' | 'shoot' | 'remove'>({ title: `Маркер ${marker.number}` }, (close) => [
    spot
      ? h(
          'div',
          { class: 'compare' },
          h('figure', null, spotPicture(spot), h('figcaption', null, 'На фото')),
          h('figure', null, h('div', { class: 'cell-swatch', style: { background: css(marker.rgb) } }), h('figcaption', null, 'Измерено')),
        )
      : h('div', { class: 'big-swatch', style: { background: css(marker.rgb) } }),
    marker.name && h('p', null, marker.name),
    h('p', { class: 'hint' }, `${from}, ${when(marker.measuredAt)}`),
    qualityNotes([{ name: String(marker.number), flags: marker.quality ?? [] }]).map((note) => h('p', { class: 'note' }, note)),
    h(
      'div',
      { class: 'stack' },
      spot && h('button', { class: 'button', type: 'button', on: { click: () => close('move') } }, 'Выбрать другое место'),
      h('button', { class: 'button', type: 'button', on: { click: () => close('shoot') } }, icon('camera'), 'Перефоткать'),
      !spot && h('p', { class: 'hint' }, 'Если цвет кажется неверным, снимите мазок или образец ещё раз. Выбрать другое место на прежнем фото можно, только пока оно открыто: снимки приложение не хранит.'),
      h('button', { class: 'button danger-text', type: 'button', on: { click: () => close('remove') } }, 'Убрать из набора'),
    ),
  ]);
  if (answer === 'move' || answer === 'shoot') go(`/markers/dropper/${marker.number}/${answer}`);
  if (answer !== 'remove') return;
  const yes = await ask({ title: `Убрать маркер ${marker.number}?`, text: 'Он перестанет предлагаться при подборе.', yes: 'Убрать', danger: true });
  if (!yes) return;
  const fresh = await loadSet();
  await saveSet({ ...fresh, markers: fresh.markers.filter(({ number }) => number !== marker.number) });
  await refresh();
}

async function addOne(): Promise<void> {
  const number = await sheet<number>({ title: 'Номер маркера', place: 'top' }, (close) => {
    const input = h('input', { type: 'text', autofocus: true, inputmode: 'numeric', maxlength: '4', autocomplete: 'off', class: 'number-input', 'aria-label': 'Номер маркера' });
    return h(
      'form',
      {
        class: 'stack',
        on: {
          submit: (event) => {
            event.preventDefault();
            if (/^[1-9]\d*$/.test(input.value.trim())) close(Number(input.value));
            else input.focus();
          },
        },
      },
      h('p', { class: 'hint' }, 'Номер написан на колпачке.'),
      input,
      h('button', { class: 'button primary', type: 'submit' }, 'Дальше'),
    );
  });
  if (number) go(`/markers/dropper/${number}`);
}
