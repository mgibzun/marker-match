/** Проверка найденного: рамка полоски, квадраты поверх фото, значки. */
import { go } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import type { LegendDetection, Point, Quad } from '../../core/index.ts';
import { loadSet, saveDraft } from '../../storage/db.ts';
import { now } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import type { Child } from '../../ui/dom.ts';
import { frameFromPoints, isInside, pointInQuad, turnAround } from '../../ui/geometry.ts';
import { icon } from '../../ui/icons.ts';
import { cutOut, PhotoView } from '../../ui/photo-view.ts';
import type { Pen } from '../../ui/photo-view.ts';
import { busy, oops, sheet, toast } from '../../ui/sheet.ts';
import { stepper } from '../../ui/stepper.ts';
import { listed, plural, qualityNotes } from '../../ui/words.ts';
import { engine } from '../photo/engine.ts';
import type { Photo } from '../photo/load.ts';
import { findLegend } from '../photo/recognize.ts';
import { DEFAULT_MODE, matchCode } from './matching.ts';
import { photoStrip } from './strip.ts';
import { fitSymbols, following, isUnread, repeated } from './symbols.ts';

const MAX_SQUARES = 60;
const FRAME_COLOR = '#ffffff';

interface Work {
  photo: Photo;
  /** Почему полоску придётся показать руками. */
  reason: string | null;
  /** Рамка полоски, сторона [0]→[1] начинается с первого значка. */
  quad: Quad;
  symbols: string[];
  /** null — рамку ещё ставят, квадраты не искали. */
  detection: LegendDetection | null;
}

let work: Work | null = null;

export const hasWork = (): boolean => work !== null;

/** Новое фото: ищем полоску автоматически, если не вышло — просим показать её. */
export async function openPhoto(photo: Photo): Promise<void> {
  const { value, reason } = await findLegend(photo);
  work = {
    photo,
    reason,
    quad: value?.strip ?? startFrame(photo),
    symbols: value?.symbols ?? [],
    detection: null,
  };
  if (value) {
    const found = await detect(work.quad, value.symbols.length);
    if (found?.squares.length) work.detection = found;
    else work.reason = 'Полоска нашлась, но границы квадратов на ней не видны.';
  }
  go('/match/check');
}

/** Рамка, с которой начинают вручную: посередине, вдоль длинной стороны фото. */
function startFrame({ width, height }: Photo): Quad {
  const [mx, my] = width >= height ? [0.12, 0.42] : [0.42, 0.12];
  return frameFromPoints([
    { x: width * mx, y: height * my },
    { x: width * (1 - mx), y: height * my },
    { x: width * (1 - mx), y: height * (1 - my) },
    { x: width * mx, y: height * (1 - my) },
  ]);
}

async function detect(quad: Quad, count?: number): Promise<LegendDetection | null> {
  if (!work) return null;
  const { image } = work.photo;
  try {
    return await busy('Измеряю цвета…', () => engine.detectLegend(image, { quad, count }));
  } catch (error) {
    oops('Не получилось измерить цвета. Попробуйте поправить рамку.', error);
    return null;
  }
}

export function checkScreen(): Screen | string {
  if (!work) return '/match';
  const state = work;
  let framing = state.detection === null;
  let touched = false;

  const view = new PhotoView({
    picture: state.photo,
    label: 'Фото с полоской цветов',
    overlay: (pen) => (framing ? drawFrame(pen, state.quad) : drawSquares(pen, state)),
    onTap: (point) => {
      if (framing || !state.detection) return;
      const index = state.detection.squares.findIndex(({ quad }) => isInside(quad, point));
      if (index >= 0) void editSymbol(state, index).then(render);
    },
  });
  const panel = h('div', { class: 'panel' });
  const footer = h('div', { class: 'stack' });

  /** После смены вида панель другой высоты: возвращаем фото в начало экрана. */
  const showPhoto = (): void => view.el.closest('main')?.scrollTo(0, 0);

  const startFraming = (): void => {
    framing = true;
    view.setHandles({
      points: [...state.quad],
      marks: ['', '', '', ''],
      names: ['Угол рамки 1', 'Угол рамки 2', 'Угол рамки 3', 'Угол рамки 4'],
      onMove: (points: Point[]) => {
        const guess = frameFromPoints(points);
        // Если человек сам перевернул начало, держимся этого конца, пока двигают углы.
        const near = (q: Quad): number => Math.hypot(q[0].x - state.quad[0].x, q[0].y - state.quad[0].y);
        const other = turnAround(guess);
        state.quad = touched && near(other) < near(guess) ? other : guess;
      },
    });
    render();
    showPhoto();
  };

  const useDetection = (detection: LegendDetection): void => {
    state.detection = detection;
    state.symbols = fitSymbols(state.symbols, detection.squares.length);
    const { squares } = detection;
    const last = squares[squares.length - 1].quad;
    // Дальше опираемся на точные границы, а не на рамку от руки.
    if (detection.confident) state.quad = [squares[0].quad[0], last[1], last[2], squares[0].quad[3]];
    framing = false;
    view.setHandles(null);
    view.focus(squares.flatMap(({ quad }) => quad), 0.07);
    render();
  };

  const find = async (): Promise<void> => {
    let found = await detect(state.quad);
    if (found && !found.squares.length) {
      const count = await askCount();
      if (count === undefined) return;
      found = await detect(state.quad, count);
    }
    if (!found) return;
    if (!found.squares.length) {
      toast('В рамке не видно полоски с цветами. Поставьте точки точнее по её углам.');
      return;
    }
    state.reason = null;
    useDetection(found);
    showPhoto();
  };

  let recount = 0;
  const setCount = (count: number): void => {
    clearTimeout(recount);
    recount = window.setTimeout(() => {
      void detect(state.quad, count).then((found) => {
        if (found?.squares.length) useDetection(found);
      });
    }, 450);
  };

  const flip = (): void => {
    touched = true;
    state.quad = turnAround(state.quad);
    if (state.detection && !framing) {
      const squares = state.detection.squares.map((square) => ({ ...square, quad: turnAround(square.quad) })).reverse();
      state.detection = { ...state.detection, squares };
    }
    render();
  };

  const finish = async (): Promise<void> => {
    const { detection, symbols, photo } = state;
    if (!detection) return;
    // Без подписи непонятно, какому значку на странице достанется маркер.
    for (let i = symbols.findIndex(isUnread); i >= 0; i = symbols.findIndex(isUnread)) {
      const done = await editSymbol(state, i);
      render();
      if (!done) return;
    }
    const { markers } = await loadSet();
    if (!markers.length) {
      toast('В наборе пока нет маркеров', { label: 'Добавить', run: () => go('/markers') });
      return;
    }
    const legend = detection.squares.map(({ measurement }, i) => ({
      symbol: symbols[i],
      lab: measurement.lab,
      rgb: measurement.rgb,
      quality: measurement.flags,
    }));
    try {
      const code = await busy('Подбираю маркеры…', () => matchCode({ legend, markers, mode: DEFAULT_MODE }));
      await saveDraft({ ...code, thumbnail: photoStrip(photo, detection.squares), createdAt: now() });
      go('/match/result');
    } catch (error) {
      oops('Не получилось подобрать маркеры. Попробуйте ещё раз.', error);
    }
  };

  function render(): void {
    view.redraw();
    if (framing || !state.detection) {
      fill(
        panel,
        state.reason && h('p', { class: 'note' }, state.reason),
        h('h2', null, 'Поставьте четыре точки по углам полоски с цветами'),
        h('p', { class: 'hint' }, 'Точки можно тянуть пальцем. Чтобы попасть точнее, приблизьте фото двумя пальцами или кнопкой «плюс».'),
        h('p', { class: 'hint' }, 'Цифра 1 на рамке показывает, с какого конца начинаются значки.'),
        flipButton(flip),
      );
      fill(footer, h('button', { class: 'button primary', type: 'button', on: { click: () => void find() } }, 'Готово, точки на местах'));
      return;
    }
    const { squares } = state.detection;
    fill(
      panel,
      h('h2', null, `Нашлось: ${plural(squares.length, 'цвет', 'цвета', 'цветов')}`),
      warnings(state, setCount),
      h('p', { class: 'hint' }, 'Сверьте значок на картинке с подписью под ней. Если подпись неверная, нажмите и исправьте.'),
      h(
        'div',
        { class: 'symbols' },
        squares.map(({ quad }, i) =>
          h(
            'button',
            {
              type: 'button',
              class: isUnread(state.symbols[i]) ? 'symbol unread' : 'symbol',
              'aria-label': isUnread(state.symbols[i])
                ? `Цвет ${i + 1}, значок не прочитан. Вписать`
                : `Цвет ${i + 1}, значок ${state.symbols[i]}. Изменить`,
              on: { click: () => void editSymbol(state, i).then(render) },
            },
            cutOut(state.photo, quad, 46, 46),
            h('span', null, state.symbols[i]),
          ),
        ),
      ),
      h('div', { class: 'field-row' }, h('span', { class: 'grow' }, 'Сколько цветов в полоске'), stepper({
        value: squares.length,
        min: 1,
        max: MAX_SQUARES,
        label: 'Сколько цветов в полоске',
        onChange: setCount,
      })),
      flipButton(flip),
      h('button', { class: 'button', type: 'button', on: { click: startFraming } }, icon('frame'), 'Поправить рамку'),
    );
    fill(footer, h('button', { class: 'button primary', type: 'button', on: { click: () => void finish() } }, 'Подобрать маркеры'));
  }

  if (framing) {
    startFraming();
    if (state.symbols.length) view.focus(state.quad, 0.2);
  } else if (state.detection) {
    useDetection(state.detection);
  }

  return {
    title: 'Проверка',
    tab: 'match',
    back: '/match',
    focused: true,
    body: h('div', { class: 'split' }, view.el, panel),
    footer,
    dispose: () => {
      clearTimeout(recount);
      view.destroy();
    },
  };
}

const flipButton = (flip: () => void): HTMLElement =>
  h('button', { class: 'button', type: 'button', on: { click: flip } }, icon('flip'), 'Начать с другого конца');

function warnings(state: Work, setCount: (count: number) => void): Child {
  const { detection, symbols } = state;
  if (!detection) return null;
  const { squares, detectedCount, confident } = detection;
  const notes: Child[] = [];
  const unread = symbols.filter(isUnread).length;
  if (unread) {
    notes.push(
      unread === 1
        ? 'Один значок прочитать не получилось. Он обведён пунктиром: нажмите на него и впишите подпись со страницы.'
        : `Не получилось прочитать значки: ${unread}. Они обведены пунктиром: нажмите и впишите подписи со страницы.`,
    );
  }
  if (detectedCount > 0 && detectedCount !== squares.length) {
    notes.push([
      `На фото видно ${plural(detectedCount, 'квадрат', 'квадрата', 'квадратов')}, а сейчас отмечено ${squares.length}. Пересчитайте их на странице.`,
      h('button', { class: 'link', type: 'button', on: { click: () => setCount(detectedCount) } }, `Поставить ${detectedCount}`),
    ]);
  } else if (!confident) {
    notes.push('Границы квадратов видны плохо. Проверьте, что каждый цвет обведён отдельно и их число верное.');
  }
  const twice = repeated(symbols);
  if (twice.length) notes.push(`Значок ${listed(twice)} встречается дважды. Проверьте подписи.`);
  notes.push(...qualityNotes(squares.map(({ measurement }, i) => ({ name: symbols[i], flags: measurement.flags }))));
  return notes.map((note) => h('div', { class: 'note' }, note));
}

/* ---------- Рисунок поверх фото ---------- */

function drawFrame(pen: Pen, quad: Quad): void {
  pen.polygon(quad, FRAME_COLOR, 2);
  pen.tag('1', pointInQuad(quad, 0.03, 0.5), 15);
}

function drawSquares(pen: Pen, { detection, symbols }: Work): void {
  if (!detection) return;
  const { squares } = detection;
  const [a, b, , d] = squares[0].quad;
  const side = Math.hypot(b.x - a.x, b.y - a.y) * pen.scale;
  const height = Math.hypot(d.x - a.x, d.y - a.y);
  for (const { quad } of squares) pen.polygon(quad, FRAME_COLOR, side > 24 ? 2 : 1);
  const size = Math.min(16, Math.max(11, side * 0.62));
  // Подписи стоят рядом с полоской, чтобы не закрывать напечатанный значок. Тесно — в два ряда через одну,
  // совсем тесно — только первая и последняя, остальные видны при приближении.
  const tight = side < size * 1.4;
  const crowded = side < size * 0.75;
  squares.forEach(({ quad }, i) => {
    if (crowded && i !== 0 && i !== squares.length - 1 && !isUnread(symbols[i])) return;
    const away = (tight && i % 2 ? 2.7 : 1.05) * size;
    pen.tag(symbols[i], pointInQuad(quad, 0.5, 1 + away / (height * pen.scale)), size, isUnread(symbols[i]));
  });
}

/* ---------- Вопросы ---------- */

function askCount(): Promise<number | undefined> {
  let count = 20;
  return sheet<number>({ title: 'Сколько цветов в полоске?' }, (close) => [
    h('p', null, 'Границы квадратов на фото не видны. Посчитайте цвета на странице, и приложение разделит полоску поровну.'),
    h('div', { class: 'center' }, stepper({ value: count, min: 1, max: MAX_SQUARES, label: 'Сколько цветов', onChange: (n) => (count = n) })),
    h('button', { class: 'button primary', type: 'button', on: { click: () => close(count) } }, 'Готово'),
  ]);
}

/** Поправить один значок. false — человек закрыл окно, ничего не вписав. */
async function editSymbol(state: Work, index: number): Promise<boolean> {
  const square = state.detection?.squares[index];
  if (!square) return false;
  const unread = isUnread(state.symbols[index]);
  const rest = state.symbols.length - index - 1;
  const entered = await sheet<{ symbol: string; fillRest: boolean }>({ title: `Значок ${index + 1}-го цвета`, place: 'top' }, (close) => {
    const input = h('input', {
      type: 'text',
      autofocus: true,
      class: 'symbol-input',
      maxlength: '3',
      autocomplete: 'off',
      autocapitalize: 'none',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'done',
      'aria-label': 'Значок',
      value: unread ? '' : state.symbols[index],
    });
    const done = (fillRest: boolean): void => {
      const symbol = input.value.trim();
      if (symbol && !isUnread(symbol)) close({ symbol, fillRest });
      else input.focus();
    };
    input.addEventListener('focus', () => input.select());
    return h(
      'form',
      {
        class: 'stack',
        on: {
          submit: (event) => {
            event.preventDefault();
            done(false);
          },
        },
      },
      unread && h('p', { class: 'hint' }, 'Подпись на фото прочитать не получилось. Посмотрите на странице и впишите её.'),
      h('div', { class: 'symbol-edit' }, cutOut(state.photo, square.quad, 104, 104), input),
      h('button', { class: 'button primary', type: 'submit' }, 'Готово'),
      rest > 0 &&
        h('button', { class: 'button', type: 'button', on: { click: () => done(true) } }, 'Готово, и следующие по порядку'),
    );
  });
  if (!entered) return false;
  state.symbols[index] = entered.symbol;
  if (!entered.fillRest) return true;
  const next = following(entered.symbol, rest);
  if (next) state.symbols.splice(index + 1, next.length, ...next);
  else toast(`Не знаю, что идёт после «${entered.symbol}». Исправьте остальные по одному.`);
  return true;
}
