/** Калибровка карточки: фото → сетка образцов → номера → запись в набор (ТЗ 4.1). */
import { DEMO_CARD } from '../../app/demo.ts';
import { go, goBack } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import type { CardRecognition } from '../../ai/index.ts';
import type { CardGrid, Measurement, Point, Quad, Tone } from '../../core/index.ts';
import { DEFAULT_COLS, DEFAULT_ROWS } from '../../storage/card-one.ts';
import { loadSet, saveSet } from '../../storage/db.ts';
import { now } from '../../storage/types.ts';
import type { CardLayout, CellColor } from '../../storage/types.ts';
import { fill, h, painted } from '../../ui/dom.ts';
import { pointInQuad } from '../../ui/geometry.ts';
import { icon } from '../../ui/icons.ts';
import { PhotoView } from '../../ui/photo-view.ts';
import type { Pen } from '../../ui/photo-view.ts';
import { ask, busy, menu, oops, sheet, toast } from '../../ui/sheet.ts';
import { stepper } from '../../ui/stepper.ts';
import { plural, qualityNotes, when } from '../../ui/words.ts';
import { engine } from '../photo/engine.ts';
import type { Photo } from '../photo/load.ts';
import { photoButtons, shootingTips } from '../photo/pick.ts';
import { findCard } from '../photo/recognize.ts';
import {
  agreement,
  apartMarker,
  applyCard,
  fillNumbers,
  firstNumbers,
  isBuiltIn,
  leftOut,
  newCard,
  putCard,
  removeCard,
  renumberCard,
  repeats,
  resizeCard,
  skipReason,
  toShoot,
} from './cards.ts';
import type { Review } from './cards.ts';
import { spotScreen } from './dropper.ts';
import { numbersBoard } from './numbers.ts';
import type { Board } from './numbers.ts';
import { findSpot, forgetCardPhoto, keepCardPhoto, keepSpot, snippet, spotPicture } from './spots.ts';
import type { Spot } from './spots.ts';

interface Work extends Review {
  photo: Photo;
  card: CardLayout;
  /** Почему сетку придётся показать руками. */
  reason: string | null;
  corners: Quad;
  /** null — образцы ещё не найдены. */
  cells: Measurement[] | null;
  /** Поправка светлоты этого фото по печати на карточке. null — печать не прочитана, цвета как на снимке. */
  tone: Tone | null;
  /** false — привязать сетку к краске не вышло. */
  snapped: boolean;
  /** Что человек решил сам: ячейка → пропустить ли её. Решение переживает новое измерение. */
  decided: Map<number, boolean>;
  /** Образцы, чей цвет человек снял сам: с другого места или с другого фото. Новое измерение сетки их не меняет. */
  retaken: Map<number, CellColor & { spot: Spot }>;
}

let work: Work | null = null;
/** Образец, из окна которого ушли измерять: вернувшись, показываем его, а не начало карточки. */
let visited: { cardId: string; cell: number } | null = null;

/* ---------- Съёмка ---------- */

export async function shootScreen([id]: string[]): Promise<Screen | string> {
  const set = await loadSet();
  const known = set.cards.find((card) => card.id === id);
  if (!known && id !== 'new') return '/markers';
  const card = known ?? newCard(set);
  const hasNumbers = card.cells.some((number) => number !== null);
  return {
    title: card.title,
    tab: 'markers',
    back: '/markers',
    focused: true,
    // У снятой карточки удаление на её собственном экране, а недоделанная открывается сразу здесь.
    actions: known && !known.colors && !isBuiltIn(id) && cardMenu(known),
    body: [
      h(
        'p',
        { class: 'lead' },
        hasNumbers
          ? `Это карточка, где первый ряд начинается с номеров ${firstNumbers(card)}. Номера уже известны, осталось снять цвета.`
          : 'Сфотографируйте раскрашенную карточку с образцами: по одной карточке на фото.',
      ),
      photoButtons({
        cameraLabel: 'Сфотографировать карточку',
        sample: { url: DEMO_CARD, label: 'Взять образец карточки' },
        onPhoto: (photo) => openCard(photo, card),
      }),
      shootingTips(
        'Карточка в кадре целиком и занимает его почти весь, видны все образцы и подписи под ними',
        'Заголовок карточки с цветной надписью ACRYLIC тоже в кадре и без бликов: по нему приложение выравнивает светлоту',
      ),
    ],
  };
}

async function openCard(photo: Photo, chosen: CardLayout): Promise<void> {
  const { value, reason } = await findCard(photo);
  let card: CardLayout = { ...chosen, cells: [...chosen.cells], names: chosen.names && [...chosen.names] };
  let unsure = new Set<number>();
  if (value) {
    const answer = await reconcile(card, value);
    if (!answer) return;
    ({ card, unsure } = answer);
  }
  // В прошлый раз эти образцы не попали в набор, и номера у них могли остаться непроверенными.
  const missed = toShoot(card, await loadSet());
  if (value && card.confirmed) {
    card = fillNumbers(card, missed, value.cells);
    unsure = new Set(value.cells.flatMap((cell, i) => (cell.unsure && missed.has(i) && cell.number === card.cells[i] ? [i] : [])));
  }
  // Два больших фото сразу телефону тяжело: прежнее больше не понадобится.
  forgetCardPhoto();
  work = {
    photo,
    card,
    reason,
    corners: value?.grid.corners ?? startCorners(photo),
    cells: null,
    tone: null,
    snapped: true,
    unsure,
    // У проверенной карточки сомневаться не в чем, даже в пустых ячейках.
    checked: new Set(card.confirmed ? [...card.cells.keys()].filter((i) => !missed.has(i)) : []),
    skipped: new Set(),
    decided: new Map(),
    retaken: new Map(),
  };
  if (value) {
    // Прочитанные номера стоят денег и времени: сразу записываем их, чтобы не потерять.
    if (!card.confirmed) await keepLayout();
    if (!(await locate(true))) work.reason = 'Карточка нашлась, но образцы на ней не видны.';
  }
  go('/markers/zones');
}

/** Сверить прочитанное с тем, что известно о карточках. null — человек передумал. */
async function reconcile(card: CardLayout, seen: CardRecognition): Promise<{ card: CardLayout; unsure: Set<number> } | null> {
  const { rows, cols } = seen.grid;
  if (card.confirmed) {
    if (agreement(card, rows, cols, seen.cells) >= 0.5) return { card, unsure: new Set() };
    const another = await ask({
      title: 'Похоже, это другая карточка',
      text: `Номера на фото не такие, как в «${card.title}». Там первый ряд начинается с ${firstNumbers(card)}.`,
      yes: 'Выбрать другое фото',
      no: 'Всё равно это она',
    });
    return another ? null : { card, unsure: new Set() };
  }
  const set = await loadSet();
  const twin = set.cards.find((other) => other.id !== card.id && other.confirmed && agreement(other, rows, cols, seen.cells) >= 0.6);
  if (twin) {
    const same = await ask({
      title: `Это «${twin.title}»?`,
      text: 'Номера на фото такие же. Если это она, вводить их заново не нужно.',
      yes: 'Да, это она',
      no: 'Нет, другая карточка',
    });
    if (same) return { card: { ...twin, cells: [...twin.cells] }, unsure: new Set() };
  }
  return {
    card: { ...card, rows, cols, cells: seen.cells.map(({ number }) => number), names: seen.cells.map(({ name }) => name) },
    unsure: new Set(seen.cells.flatMap((cell, i) => (cell.unsure ? [i] : []))),
  };
}

/** Сохранить номера недоделанной карточки. Цвета попадут в набор только в конце. */
async function keepLayout(): Promise<void> {
  if (!work || work.card.confirmed) return;
  const { colors: _, ...card } = work.card;
  try {
    await saveSet(putCard(await loadSet(), card));
  } catch (error) {
    console.warn('Черновик карточки не записан', error);
  }
}

const startCorners = ({ width, height }: Photo): Quad => [
  { x: width * 0.15, y: height * 0.35 },
  { x: width * 0.85, y: height * 0.35 },
  { x: width * 0.85, y: height * 0.65 },
  { x: width * 0.15, y: height * 0.65 },
];

/** Измерить образцы по сетке. snap — сначала подогнать сетку к пятнам краски. */
async function locate(snap: boolean): Promise<boolean> {
  if (!work) return false;
  const state = work;
  const { image } = state.photo;
  try {
    const set = await loadSet();
    await busy('Измеряю цвета…', async () => {
      let grid: CardGrid = { corners: state.corners, rows: state.card.rows, cols: state.card.cols };
      if (snap) {
        const result = await engine.refineCardGrid(image, grid);
        grid = result.grid;
        state.snapped = result.refined;
      }
      const { cells, tone } = await engine.measureCard(image, grid);
      // Места, выбранные раньше на этом же фото, переводим в ту же шкалу светлоты, что и остальные образцы.
      for (const [i, { spot }] of state.retaken) {
        if (spot.photo !== state.photo || !('radius' in spot.mark)) continue;
        const { lab, rgb, flags } = await engine.measurePoint(image, spot.point, spot.mark.radius, tone);
        state.retaken.set(i, { lab, rgb, flags, spot: { ...spot, tone } });
      }
      state.corners = grid.corners;
      state.cells = cells;
      state.tone = tone;
      state.card.colors = cells.map(({ lab, rgb, flags }, i) => {
        const own = state.retaken.get(i);
        return own ? { lab: own.lab, rgb: own.rgb, flags: own.flags } : { lab, rgb, flags };
      });
      state.skipped = new Set(
        [...cells.keys()].filter((i) => state.decided.get(i) ?? skipReason(state.card, i, set, state.unsure) !== null),
      );
    });
    return true;
  } catch (error) {
    oops('Не получилось измерить цвета. Поставьте точки точнее.', error);
    return false;
  }
}

/* ---------- Положение образцов ---------- */

const CORNER_NAMES = [
  'Первый образец верхнего ряда',
  'Последний образец верхнего ряда',
  'Последний образец нижнего ряда',
  'Первый образец нижнего ряда',
];

export function zonesScreen(): Screen | string {
  if (!work) return '/markers';
  const state = work;
  let manual = state.cells === null;
  let dragging = false;
  const view = new PhotoView({
    picture: state.photo,
    label: 'Фото карточки с образцами',
    overlay: (pen) => (state.cells && !dragging ? drawZones(pen, state.cells) : drawGrid(pen, state)),
  });
  const panel = h('div', { class: 'panel' });
  const footer = h('div', { class: 'stack' });

  const placeHandles = (): void =>
    view.setHandles({
      points: [...state.corners],
      // Когда образцы найдены, цифры только закрывали бы угловые рамки.
      marks: manual ? ['1', '2', '3', '4'] : ['', '', '', ''],
      names: CORNER_NAMES,
      onMove: (points: Point[]) => {
        dragging = true;
        state.corners = points as Quad;
      },
      onRelease: () => {
        dragging = false;
        // Дальше сетка стоит так, как её поставил человек: сама она больше не сдвигается.
        if (!manual) void locate(false).then(render);
      },
    });

  const find = async (snap: boolean): Promise<void> => {
    if (!(await locate(snap))) return;
    manual = false;
    state.reason = null;
    placeHandles();
    view.focus(gridOutline(state), 0.02);
    render();
  };

  const resize = (rows: number, cols: number): void => {
    state.card = resizeCard(state.card, rows, cols);
    state.unsure.clear();
    state.decided.clear();
    state.retaken.clear();
    if (manual) view.redraw();
    else void locate(false).then(render);
  };

  function render(): void {
    view.redraw();
    const { card } = state;
    fill(
      panel,
      state.reason && h('p', { class: 'note' }, state.reason),
      manual
        ? [
            h('h2', null, 'Поставьте точки на угловые образцы'),
            h('p', { class: 'hint' }, 'Точка 1 — в середину первого образца верхнего ряда, 2 — последнего в этом ряду, 3 — последнего в нижнем ряду, 4 — первого в нижнем.'),
          ]
        : [
            h('h2', null, 'Проверьте рамки'),
            !state.snapped && h('p', { class: 'note' }, 'Точно подогнать рамки к краске не получилось. Посмотрите, все ли они лежат внутри образцов.'),
            h('p', { class: 'hint' }, 'Каждая рамка должна лежать внутри своей краски. Если сетка съехала, поправьте точки в углах.'),
            !state.tone && toneNote(state),
          ],
      !card.confirmed && [
        h('div', { class: 'field-row' }, h('span', { class: 'grow' }, 'Рядов'), stepper({ value: card.rows, min: 1, max: 20, label: 'Рядов', onChange: (rows) => resize(rows, state.card.cols) })),
        h('div', { class: 'field-row' }, h('span', { class: 'grow' }, 'Образцов в ряду'), stepper({ value: card.cols, min: 1, max: 24, label: 'Образцов в ряду', onChange: (cols) => resize(state.card.rows, cols) })),
      ],
      !manual && h('button', { class: 'button', type: 'button', on: { click: () => void find(true) } }, icon('frame'), 'Подогнать к краске'),
    );
    fill(
      footer,
      manual
        ? h('button', { class: 'button primary', type: 'button', on: { click: () => void find(true) } }, 'Готово, точки на местах')
        : [
            h('button', { class: 'button primary', type: 'button', on: { click: () => go('/markers/numbers') } }, 'Рамки на месте, дальше'),
            !state.tone && isUsual(card) && h('button', { class: 'button', type: 'button', on: { click: () => go(shootPath(card)) } }, icon('camera'), 'Переснять карточку'),
          ],
    );
  }

  placeHandles();
  if (!manual) view.focus(gridOutline(state), 0.02);
  render();
  return {
    title: state.card.title,
    tab: 'markers',
    back: shootPath(state.card),
    focused: true,
    body: h('div', { class: 'split' }, view.el, panel),
    footer,
    dispose: () => view.destroy(),
  };
}

/** Печать известна только у карточек обычного размера: у других светлоту не выровнять и пересъёмкой. */
const isUsual = ({ rows, cols }: CardLayout): boolean => rows === DEFAULT_ROWS && cols === DEFAULT_COLS;

/** Светлота не выровнена. Переснять или продолжить — кнопками внизу. */
function toneNote({ card }: Work): HTMLElement {
  return h(
    'div',
    { class: 'note' },
    h(
      'p',
      null,
      isUsual(card)
        ? 'Не получилось выровнять светлоту: заголовок карточки с цветной надписью должен целиком попасть в кадр, без бликов.'
        : `Светлоту приложение выравнивает только у карточек, где ${DEFAULT_ROWS} рядов по ${DEFAULT_COLS} образцов.`,
    ),
    h('p', null, 'Если продолжить, цвета могут получиться темнее или светлее настоящих.'),
  );
}

const shootPath = ({ id, confirmed, cells }: CardLayout): string => `/markers/shoot/${confirmed || cells.some((number) => number !== null) ? id : 'new'}`;

/** Точка сетки: ряд и место могут быть дробными и выходить за крайние образцы. */
function gridPoint({ corners, card }: Work, row: number, col: number): Point {
  return pointInQuad(corners, card.cols > 1 ? col / (card.cols - 1) : 0, card.rows > 1 ? row / (card.rows - 1) : 0);
}

const gridOutline = (state: Work): Point[] => {
  const { rows, cols } = state.card;
  return [gridPoint(state, -0.6, -0.6), gridPoint(state, -0.6, cols - 0.4), gridPoint(state, rows - 0.4, cols - 0.4), gridPoint(state, rows - 0.4, -0.6)];
};

function drawGrid(pen: Pen, state: Work): void {
  pen.polygon(state.corners, '#ffffff', 1.5);
  for (let row = 0; row < state.card.rows; row++) {
    for (let col = 0; col < state.card.cols; col++) pen.dot(gridPoint(state, row, col), 2.5, '#ffffff');
  }
}

function drawZones(pen: Pen, cells: Measurement[]): void {
  for (const { zone } of cells) pen.polygon(zone, '#ffffff', 1.25);
}

/* ---------- Номера ---------- */

/** Откуда снят цвет образца. Вокруг видна и подпись под ним. */
function spotOf(state: Work, cell: number): Spot {
  const own = state.retaken.get(cell);
  if (own) return own.spot;
  const [row, col] = [Math.floor(cell / state.card.cols), cell % state.card.cols];
  const quad: Quad = [
    gridPoint(state, row - 0.36, col - 0.56),
    gridPoint(state, row - 0.36, col + 0.56),
    gridPoint(state, row + 0.66, col + 0.56),
    gridPoint(state, row + 0.66, col - 0.56),
  ];
  const point = gridPoint(state, row, col);
  return { photo: state.photo, quad, point, mark: state.cells?.[cell].zone ?? { center: point, radius: 1 }, tone: state.tone };
}

export async function numbersScreen(): Promise<Screen | string> {
  if (!work?.cells) return '/markers';
  const state = work;
  const { card } = state;
  const set = await loadSet();
  const board = numbersBoard({
    card,
    set,
    unsure: state.unsure,
    checked: state.checked,
    skipped: state.skipped,
    draft: true,
    picture: (cell) => spotPicture(spotOf(state, cell)),
    onChange: () => void keepLayout(),
    onSkip: (cell, skip) => state.decided.set(cell, skip),
    onMeasure: (cell, how) => {
      visited = { cardId: card.id, cell };
      go(`/markers/sample/${cell}/${how}`);
    },
  });
  comeBack(card, board);
  const place = (i: number): string => `ряд ${Math.floor(i / card.cols) + 1}, место ${(i % card.cols) + 1}`;
  // О пропущенных образцах уже сказано в сводке над сеткой.
  const notes = qualityNotes(
    (card.colors ?? []).flatMap(({ flags }, i) => (state.skipped.has(i) ? [] : [{ name: String(card.cells[i] ?? place(i)), flags }])),
  );

  const save = async (): Promise<void> => {
    if (!(await settleDoubts(board.doubts(), card, state.skipped, (cells) => board.edit(cells)))) return;
    const count = card.cells.filter((number, i) => number !== null && !state.skipped.has(i)).length;
    if (!count) {
      toast('Записывать пока нечего: нет ни одного закрашенного образца с номером');
      return;
    }
    const fresh = await loadSet();
    const before = fresh.cards.find(({ id }) => id === card.id);
    if (before?.measuredAt) {
      const keeps = fresh.markers.some(({ number }) => state.skipped.has(card.cells.indexOf(number)));
      const replace = await ask({
        title: 'Заменить прежние цвета?',
        text: `«${card.title}» уже измерена: ${when(before.measuredAt)}. Новые цвета встанут на место прежних${keeps ? ', а у пропущенных образцов останутся прежние' : ''}.`,
        yes: 'Заменить',
      });
      if (!replace) return;
    }
    try {
      // Номер пропущенного образца никто не проверял: если он прочитан неуверенно, спросим при следующей съёмке.
      const guess = (i: number): boolean => state.skipped.has(i) && state.unsure.has(i);
      const done: CardLayout = {
        ...card,
        cells: card.cells.map((number, i) => (guess(i) ? null : number)),
        names: card.names?.map((name, i) => (guess(i) ? null : name)),
        confirmed: true,
        measuredAt: now(),
      };
      await saveSet(applyCard(fresh, done, state.skipped));
      // Пока приложение открыто, на этом фото ещё можно выбрать другое место.
      keepCardPhoto(state.photo);
      done.cells.forEach((number, i) => {
        if (number !== null && done.colors) keepSpot(number, done.colors[i].lab, spotOf(state, i));
      });
      work = null;
      toast(`${done.title} сохранена: ${plural(count, 'маркер', 'маркера', 'маркеров')}`);
      go('/markers', { replace: true });
    } catch (error) {
      oops('Не получилось сохранить. Проверьте, есть ли на телефоне свободное место.', error);
    }
  };

  return {
    title: 'Номера и цвета',
    tab: 'markers',
    back: '/markers/zones',
    focused: true,
    body: [notes.map((note) => h('p', { class: 'note' }, note)), board.el],
    footer: h('button', { class: 'button primary', type: 'button', on: { click: () => void save() } }, 'Сохранить'),
  };
}

/** Вернулись из измерения одного образца: показать его, а не начало карточки. */
function comeBack({ id }: CardLayout, board: Board): void {
  const cell = visited?.cardId === id ? visited.cell : null;
  visited = null;
  if (cell !== null) void painted().then(() => board.reveal(cell));
}

/** Один образец недоделанной карточки: другое место на том же фото (move) или новое фото (shoot). */
export function sampleScreen([param, how]: string[]): Screen | string {
  const cell = Number(param);
  if (!work?.cells?.[cell]) return '/markers';
  const state = work;
  const number = state.card.cells[cell];
  const spot = spotOf(state, cell);
  const name = number === null ? 'Образец' : `Маркер ${number}`;
  return spotScreen({
    title: name,
    saveLabel: 'Взять этот цвет',
    back: '/markers/numbers',
    start: how === 'move' ? spot : null,
    save: async ({ lab, rgb, flags }, chosen) => {
      const color: CellColor = { lab, rgb, flags };
      state.retaken.set(cell, { ...color, spot: chosen.photo === spot.photo ? chosen : snippet(chosen) });
      state.card.colors = state.card.colors?.map((old, i) => (i === cell ? color : old));
      // Человек сам выбрал это место, поэтому образец идёт в набор даже с отметкой.
      state.skipped.delete(cell);
      state.decided.set(cell, false);
      toast(`${name}: цвет обновлён. Сохраните карточку, когда проверите остальные`);
    },
  });
}

/** Перед записью: повторы нужно исправить, остальное можно оставить как есть. true — можно записывать. */
async function settleDoubts(
  left: Map<number, string>,
  card: CardLayout,
  skipped: ReadonlySet<number>,
  edit: (cells: number[]) => Promise<void>,
): Promise<boolean> {
  if (!left.size) return true;
  const cells = [...left.keys()];
  const twice = repeats(card, skipped);
  if (twice.length) {
    await ask({
      title: 'Один номер стоит дважды',
      text: `Номер ${card.cells[twice[0]]} встречается на карточке больше одного раза. Исправьте его, и можно сохранять.`,
      yes: 'Исправить',
      no: 'Позже',
    }).then((yes) => (yes ? edit(twice) : undefined));
    return false;
  }
  const answer = await sheet<'check' | 'save'>({ title: 'Не все номера проверены' }, (close) => [
    h('p', null, `Осталось проверить: ${cells.length}. Образцы без номера в набор не попадут.`),
    h(
      'div',
      { class: 'stack' },
      h('button', { class: 'button primary', type: 'button', on: { click: () => close('check') } }, 'Проверить'),
      h('button', { class: 'button', type: 'button', on: { click: () => close('save') } }, 'Сохранить как есть'),
    ),
  ]);
  if (answer === 'check') await edit(cells);
  return answer === 'save';
}

/* ---------- Готовая карточка ---------- */

export async function cardScreen([id]: string[]): Promise<Screen | string> {
  const set = await loadSet();
  const saved = set.cards.find((card) => card.id === id);
  if (!saved) return '/markers';
  if (!saved.colors) return `/markers/shoot/${id}`;
  const card: CardLayout = { ...saved, cells: [...saved.cells], names: saved.names && [...saved.names] };
  const skipped = leftOut(saved, set);
  const spotIn = (cell: number): Spot | null => findSpot(saved.cells[cell], saved.colors?.[cell]?.lab);
  const footer = h('div', { class: 'stack' });
  const board = numbersBoard({
    card,
    set,
    unsure: new Set(),
    checked: new Set(card.cells.keys()),
    skipped,
    draft: false,
    picture: (cell) => {
      const spot = spotIn(cell);
      return spot && spotPicture(spot);
    },
    onChange: () => fill(footer, h('button', { class: 'button primary', type: 'button', on: { click: () => void save() } }, 'Сохранить изменения')),
    onMeasure: (cell, how) => void measureAlone(cell, how),
  });
  comeBack(card, board);
  const save = async (): Promise<void> => {
    if (!(await settleDoubts(board.doubts(), card, skipped, (cells) => board.edit(cells)))) return;
    try {
      await saveSet(renumberCard(await loadSet(), card, skipped));
      fill(footer);
      toast('Изменения сохранены');
    } catch (error) {
      oops('Не получилось сохранить.', error);
    }
  };
  /** Уходим с экрана, поэтому сначала записываем правки. */
  const measureAlone = async (cell: number, how: 'move' | 'shoot'): Promise<void> => {
    if (footer.hasChildNodes()) await save();
    if (footer.hasChildNodes()) return;
    visited = { cardId: id, cell };
    go(`/markers/dropper/${card.cells[cell] ?? apartMarker(card, cell, set)?.number}/${how}`);
  };
  return {
    title: card.title,
    tab: 'markers',
    back: '/markers',
    focused: true,
    actions: cardMenu(saved),
    body: [
      card.measuredAt && h('p', { class: 'hint' }, `Цвета сняты: ${when(card.measuredAt)}`),
      h('button', { class: 'button', type: 'button', on: { click: () => go(`/markers/shoot/${id}`) } }, icon('camera'), 'Переснять карточку'),
      board.el,
    ],
    footer,
  };
}

/** «Ещё» → удалить. Одинаково для снятой карточки и для той, что бросили на полпути. */
function cardMenu({ id, title, colors }: CardLayout): HTMLElement {
  const label = isBuiltIn(id) ? 'Стереть цвета карточки' : 'Удалить карточку';
  const remove = async (): Promise<void> => {
    const yes = await ask({
      title: `${label}?`,
      text: isBuiltIn(id)
        ? 'Маркеры этой карточки удалятся из набора. Номера останутся: чтобы вернуть цвета, достаточно снять карточку заново.'
        : colors
          ? `«${title}» и цвета её маркеров удалятся из набора. Чтобы вернуть их, карточку придётся снять заново.`
          : `«${title}» удалится вместе со своими номерами. Цвета с неё ещё не сняты, поэтому маркеры в наборе останутся как есть.`,
      yes: 'Удалить',
      danger: true,
    });
    if (!yes) return;
    try {
      await saveSet(removeCard(await loadSet(), id));
      if (work?.card.id === id) work = null;
      toast(isBuiltIn(id) ? 'Цвета карточки стёрты' : `${title} удалена`);
      goBack('/markers');
    } catch (error) {
      oops('Не получилось удалить.', error);
    }
  };
  return h(
    'button',
    { class: 'icon-button', type: 'button', 'aria-label': 'Ещё', on: { click: () => void menu(title, [{ label, danger: true, run: () => void remove() }]) } },
    icon('more'),
  );
}
