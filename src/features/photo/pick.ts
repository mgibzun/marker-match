/** Кнопки «сфотографировать» и «выбрать фото», памятка о съёмке. */
import { isDemo } from '../../app/demo.ts';
import { h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { busy, oops } from '../../ui/sheet.ts';
import { loadPhoto } from './load.ts';
import type { Photo } from './load.ts';

export interface PickOptions {
  cameraLabel: string;
  /** Съёмка здесь — запасной путь: кнопка камеры обычная, а не главная. */
  second?: boolean;
  /** Фото для демонстрации (?demo=1). */
  sample: { url: string | (() => Promise<Blob>); label: string };
  onPhoto: (photo: Photo) => void | Promise<void>;
}

export function photoButtons({ cameraLabel, second, sample, onPhoto }: PickOptions): HTMLElement {
  const take = async (source: Blob | PickOptions['sample']['url']): Promise<void> => {
    let photo: Photo;
    try {
      photo = await busy('Открываю фото…', async () =>
        loadPhoto(source instanceof Blob ? source : typeof source === 'string' ? await download(source) : await source()),
      );
    } catch (error) {
      oops('Не получилось открыть фото. Попробуйте другое: подойдут JPEG и PNG.', error);
      return;
    }
    await onPhoto(photo);
  };
  const input = (camera: boolean): HTMLInputElement => {
    const el = h('input', {
      type: 'file',
      accept: 'image/*',
      capture: camera ? 'environment' : null,
      class: 'visually-hidden',
      tabindex: '-1',
      'aria-hidden': 'true',
      'data-photo': camera ? 'camera' : 'gallery',
      on: {
        change: () => {
          const file = el.files?.[0];
          // Сброс: то же фото можно выбрать ещё раз.
          el.value = '';
          if (file) void take(file);
        },
      },
    });
    return el;
  };
  const camera = input(true);
  const gallery = input(false);
  return h(
    'div',
    { class: 'stack' },
    camera,
    gallery,
    h('button', { class: second ? 'button' : 'button primary big', type: 'button', on: { click: () => camera.click() } }, icon('camera'), cameraLabel),
    h('button', { class: 'button', type: 'button', on: { click: () => gallery.click() } }, icon('image'), 'Выбрать фото'),
    isDemo && h('button', { class: 'button', type: 'button', on: { click: () => void take(sample.url) } }, sample.label),
  );
}

async function download(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Образца нет: ${url}`);
  return response.blob();
}

/** Памятка о съёмке (ТЗ 6.5). first — правила для того, что снимают сейчас. */
export function shootingTips(...first: string[]): HTMLElement {
  return h(
    'section',
    { class: 'tips' },
    h('h2', null, icon('sun'), 'Чтобы цвета получились верными'),
    h(
      'ul',
      null,
      [
        ...first,
        'Не снимайте под прямым солнцем: краска бликует. Лучше в тени или днём у окна',
        'Весь лист в одном свете, без тени от руки или телефона',
        'Карточки и страницы снимайте в одинаковых условиях: на том же месте и при похожем свете',
        'Без вспышки, телефон прямо над листом',
      ].map((tip) => h('li', null, tip)),
    ),
  );
}
