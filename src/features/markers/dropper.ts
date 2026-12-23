/** Пипетка: измерить цвет одного маркера по фото (ТЗ FR-5). */
import { DEMO_CARD } from '../../app/demo.ts';
import { cameFrom, goBack } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import type { Measurement, Point } from '../../core/index.ts';
import { loadSet, saveSet } from '../../storage/db.ts';
import { now } from '../../storage/types.ts';
import { fill, h, painted } from '../../ui/dom.ts';
import { PhotoView } from '../../ui/photo-view.ts';
import { oops, toast } from '../../ui/sheet.ts';
import { css, qualityNotes } from '../../ui/words.ts';
import { engine } from '../photo/engine.ts';
import type { Photo } from '../photo/load.ts';
import { photoButtons, shootingTips } from '../photo/pick.ts';

/** Радиус кружка на экране. Приблизили фото — кружок захватывает меньший участок краски. */
const RADIUS = 15;

export async function dropperScreen([param]: string[]): Promise<Screen | string> {
  const number = Number(param);
  if (!Number.isInteger(number) || number <= 0) return '/markers';
  // Из карточки сюда приходят за одним образцом и возвращаются к ней же: она может быть ещё не сохранена.
  const parent = /^\/markers\/(numbers$|card\/)/.test(cameFrom()) ? cameFrom() : '/markers';
  const body = h('div', { class: 'column' });
  const footer = h('div', { class: 'stack' });
  let view: PhotoView | null = null;
  let result: Measurement | null = null;
  let again = 0;

  const save = async (): Promise<void> => {
    if (!result) return;
    const { lab, rgb, flags } = result;
    const set = await loadSet();
    const old = set.markers.find((marker) => marker.number === number);
    const name = old?.name ?? set.cards.map(({ cells, names }) => names?.[cells.indexOf(number)]).find(Boolean) ?? undefined;
    const marker = { number, name, lab, rgb, enabled: old?.enabled ?? true, measuredAt: now(), quality: flags };
    try {
      await saveSet({ ...set, markers: [...set.markers.filter((item) => item !== old), marker].sort((a, b) => a.number - b.number) });
      toast(`Цвет маркера ${number} записан`);
      goBack(parent);
    } catch (error) {
      oops('Не получилось сохранить.', error);
    }
  };

  const open = (photo: Photo): void => {
    const panel = h('div', { class: 'panel' });
    let point: Point = { x: photo.width / 2, y: photo.height / 2 };
    let turn = 0;
    const measure = async (): Promise<void> => {
      if (!view) return;
      const mine = ++turn;
      const found = await engine.measurePoint(photo.image, point, RADIUS / view.scale);
      if (mine !== turn) return;
      result = found;
      fill(
        panel,
        h('h2', null, 'Поставьте кружок на краску'),
        // Предупреждения первыми: под плашкой их закрыла бы нижняя кнопка.
        found.flags.includes('unpainted') && h('p', { class: 'note' }, 'Здесь похоже на чистую бумагу. Поставьте кружок на краску. Если это очень светлый маркер, цвет можно записать.'),
        found.flags.includes('glare') &&
          h('p', { class: 'note' }, 'Здесь блик, и цвет получается светлее настоящего. Сдвиньте кружок туда, где блика нет, или переснимите без прямого света.'),
        // Блик ядро отмечает и как неровный цвет: о нём уже сказано.
        qualityNotes([{ name: String(number), flags: found.flags.includes('glare') ? found.flags.filter((flag) => flag !== 'glare' && flag !== 'uneven') : found.flags }]).map(
          (note) => h('p', { class: 'note' }, note),
        ),
        h('div', { class: 'big-swatch', style: { background: css(found.rgb) } }),
        h('p', { class: 'hint' }, 'Весь кружок должен лежать внутри цвета. Если образец мелкий, приблизьте фото.'),
      );
      fill(footer, h('button', { class: 'button primary', type: 'button', on: { click: () => void save() } }, `Записать цвет маркера ${number}`));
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
    view?.destroy();
    view = new PhotoView({
      picture: photo,
      label: `Фото с краской маркера ${number}`,
      onTap: place,
      onZoom: () => {
        clearTimeout(again);
        again = window.setTimeout(run, 200);
      },
    });
    fill(body, h('div', { class: 'split' }, view.el, panel));
    // Размер окна известен только после показа.
    void painted().then(() => place(point));
  };

  fill(
    body,
    h('p', { class: 'lead' }, 'Сфотографируйте крупно мазок этого маркера на белой бумаге или его образец на карточке. Рядом с краской должна быть видна чистая бумага.'),
    photoButtons({
      cameraLabel: 'Сфотографировать мазок',
      sample: { url: DEMO_CARD, label: 'Взять образец карточки' },
      onPhoto: open,
    }),
    shootingTips('Мазок ровный и хорошо просохший'),
  );
  return {
    title: `Маркер ${number}`,
    tab: 'markers',
    back: parent,
    focused: true,
    body,
    footer,
    dispose: () => {
      clearTimeout(again);
      view?.destroy();
    },
  };
}
