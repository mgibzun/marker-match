/** Пипетка: снять цвет с выбранного места на фото. Для одного маркера (ТЗ FR-5) и для образца карточки (FR-34). */
import { DEMO_CARD } from '../../app/demo.ts';
import { cameFrom, goBack } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import type { Measurement, Point } from '../../core/index.ts';
import { loadSet, saveSet } from '../../storage/db.ts';
import { fill, h, painted } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { PhotoView } from '../../ui/photo-view.ts';
import { oops, toast } from '../../ui/sheet.ts';
import { css, qualityNotes } from '../../ui/words.ts';
import { engine } from '../photo/engine.ts';
import type { Photo } from '../photo/load.ts';
import { photoButtons, shootingTips } from '../photo/pick.ts';
import { applyOne } from './cards.ts';
import { circleSpot, findSpot, keepSpot, snippet, spotColor } from './spots.ts';
import type { Spot } from './spots.ts';

/** Радиус кружка на экране. Приблизили фото — кружок захватывает меньший участок краски. */
const RADIUS = 15;

export interface SpotTask {
  title: string;
  saveLabel: string;
  back: string;
  /** Место на уже открытом фото. null — сначала нужно снять. */
  start: Spot | null;
  save: (found: Measurement, spot: Spot) => Promise<void>;
}

/** Маркер из набора: измерить впервые, перефотографировать или (how = move) выбрать другое место на том же фото. */
export async function dropperScreen([param, how]: string[]): Promise<Screen | string> {
  const number = Number(param);
  if (!Number.isInteger(number) || number <= 0) return '/markers';
  // Из карточки сюда приходят за одним образцом и возвращаются к ней же.
  const parent = cameFrom().startsWith('/markers/card/') ? cameFrom() : '/markers';
  const start = how === 'move' ? findSpot(number, (await loadSet()).markers.find((marker) => marker.number === number)?.lab) : null;
  return spotScreen({
    title: `Маркер ${number}`,
    saveLabel: `Записать цвет маркера ${number}`,
    back: parent,
    start,
    save: async (found, spot) => {
      await saveSet(applyOne(await loadSet(), number, spotColor(found, spot)));
      keepSpot(number, found.lab, spot.photo === start?.photo ? spot : snippet(spot));
      toast(`Цвет маркера ${number} записан`);
    },
  });
}

export function spotScreen({ title, saveLabel, back, start, save }: SpotTask): Screen {
  const body = h('div', { class: 'column' });
  const footer = h('div', { class: 'stack' });
  let view: PhotoView | null = null;
  let result: { found: Measurement; spot: Spot } | null = null;
  let again = 0;
  /** Растёт с каждым измерением и новым фото: запоздавший ответ не нужен. */
  let turn = 0;

  const record = async (): Promise<void> => {
    if (!result) return;
    try {
      await save(result.found, result.spot);
      goBack(back);
    } catch (error) {
      oops('Не получилось сохранить.', error);
    }
  };

  const close = (): void => {
    clearTimeout(again);
    turn++;
    view?.destroy();
    view = null;
    result = null;
  };

  /** Сначала снять: крупный мазок или один образец карточки. */
  const shoot = (): void => {
    close();
    fill(footer);
    fill(
      body,
      h('p', { class: 'lead' }, 'Сфотографируйте крупно мазок этого маркера на белой бумаге или его образец на карточке. Рядом с краской должна быть видна чистая бумага.'),
      photoButtons({
        cameraLabel: 'Сфотографировать мазок',
        sample: { url: DEMO_CARD, label: 'Взять образец карточки' },
        onPhoto: (photo) => open(photo),
      }),
      shootingTips('Мазок ровный и хорошо просохший'),
    );
  };

  const open = (photo: Photo, from: Spot | null = null): void => {
    close();
    const panel = h('div', { class: 'panel' });
    let point: Point = from?.point ?? { x: photo.width / 2, y: photo.height / 2 };
    const measure = async (): Promise<void> => {
      if (!view) return;
      const mine = ++turn;
      const [at, radius] = [point, RADIUS / view.scale];
      const found = await engine.measurePoint(photo.image, at, radius, from?.tone);
      if (mine !== turn) return;
      result = { found, spot: circleSpot(photo, at, radius, from) };
      fill(
        panel,
        h('h2', null, from ? 'Выберите другое место' : 'Поставьте кружок на краску'),
        // Предупреждения первыми: под плашкой их закрыла бы нижняя кнопка.
        found.flags.includes('unpainted') && h('p', { class: 'note' }, 'Здесь похоже на чистую бумагу. Поставьте кружок на краску. Если это очень светлый маркер, цвет можно записать.'),
        found.flags.includes('glare') &&
          h('p', { class: 'note' }, 'Здесь блик, и цвет получается светлее настоящего. Сдвиньте кружок туда, где блика нет, или переснимите без прямого света.'),
        // Блик ядро отмечает и как неровный цвет: о нём уже сказано.
        qualityNotes([{ name: title, flags: found.flags.includes('glare') ? found.flags.filter((flag) => flag !== 'glare' && flag !== 'uneven') : found.flags }]).map(
          (note) => h('p', { class: 'note' }, note),
        ),
        h('div', { class: 'big-swatch', style: { background: css(found.rgb) } }),
        h('p', { class: 'hint' }, 'Нажмите на нужное место или передвиньте кружок. Он весь должен лежать внутри цвета. Если образец мелкий, приблизьте фото.'),
        h('button', { class: 'button', type: 'button', on: { click: shoot } }, icon('camera'), 'Перефоткать'),
      );
      fill(footer, h('button', { class: 'button primary', type: 'button', on: { click: () => void record() } }, saveLabel));
    };
    const run = (): void => void measure().catch((error: unknown) => oops('Не получилось измерить цвет.', error));
    const place = (next: Point): void => {
      point = next;
      view?.setHandles({
        points: [point],
        marks: [''],
        names: ['Где измерить цвет'],
        onMove: ([moved]) => (point = moved),
        onRelease: run,
      });
      run();
    };
    const shown = new PhotoView({
      picture: photo,
      label: `Фото с краской. ${title}`,
      onTap: place,
      onZoom: () => {
        clearTimeout(again);
        again = window.setTimeout(run, 200);
      },
    });
    view = shown;
    if (from) shown.focus(from.quad, 0.12);
    fill(body, h('div', { class: 'split' }, shown.el, panel));
    // Размер окна известен только после показа.
    void painted().then(() => view === shown && place(point));
  };

  if (start) open(start.photo, start);
  else shoot();
  return { title, tab: 'markers', back, focused: true, body, footer, dispose: close };
}
