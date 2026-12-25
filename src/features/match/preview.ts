/** Превью страницы: картинка образца, перекрашенная выбранными маркерами (ТЗ FR-36). */
import type { Point, RasterImage, ReferenceAnalysis } from '../../core/index.ts';
import { PAPER } from '../../storage/class-map.ts';
import type { PageCode, StoredReference } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { PhotoView } from '../../ui/photo-view.ts';
import { sheet } from '../../ui/sheet.ts';
import { markerColors, openReference, paintWith, shareOf } from './reference.ts';

type View = 'mine' | 'book';
const VIEWS: { view: View; label: string; title: string }[] = [
  { view: 'mine', label: 'Вашими маркерами', title: 'Так получится вашими маркерами' },
  { view: 'book', label: 'Как в книге', title: 'Так в книге' },
];
/** Чем и насколько приглушаются остальные цвета, когда один выбран. */
const FADE = [244, 239, 231];
const FADE_SHARE = 0.78;
/** Промахнулись мимо краски на столько точек картинки — берём ближайший цвет. */
const REACH = 6;

export interface Preview {
  el: HTMLElement;
  /** Перекрасить под этот код и выделить значок. selected = -1 — ничего не выделено. */
  update: (code: PageCode, selected: number) => void;
}

export function previewBox(reference: StoredReference, onPick: (index: number) => void): Preview {
  const { width, height, symbols } = reference;
  const canvas = h('canvas', { width, height, role: 'img' });
  const title = h('h2');
  const caption = h('p', { class: 'hint', role: 'status' });
  const tabs = h('div', { class: 'segments whole', role: 'group', 'aria-label': 'Какую картинку показать' });
  const wide = width > height * 1.05;
  const problem = h('p', { class: 'note', hidden: true });
  const el = h(
    'section',
    { class: wide ? 'preview wide' : 'preview' },
    h('div', { class: 'preview-picture' }, canvas),
    h(
      'div',
      { class: 'preview-side' },
      title,
      tabs,
      h('button', { class: 'button small', type: 'button', on: { click: () => void enlarge() } }, icon('frame'), 'Крупно'),
      caption,
    ),
    problem,
  );
  const ctx = canvas.getContext('2d');
  let view: View = 'mine';
  let analysis: ReferenceAnalysis | null = null;
  let mine: RasterImage | null = null;
  let code: PageCode | null = null;
  let selected = -1;
  let paintedWith = '';
  let turn = 0;
  let large: PhotoView | null = null;

  const complain = (text: string): void => {
    problem.textContent = text;
    problem.hidden = false;
  };
  if (!reference.confident) complain('Картинка разобрана неуверенно: часть цветов может стоять не на своих местах. Снимите образец ровнее и крупнее.');

  const opened = openReference(reference);
  opened.then(
    (found) => {
      analysis = found;
      draw();
    },
    (error: unknown) => {
      console.error(error);
      complain('Картинка образца не открылась. Снимите образец заново.');
    },
  );

  function draw(): void {
    const { label: _, title: text } = VIEWS.find((item) => item.view === view) ?? VIEWS[0];
    title.textContent = text;
    canvas.setAttribute('aria-label', text);
    fill(
      tabs,
      VIEWS.map((item) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(item.view === view),
            on: {
              click: () => {
                view = item.view;
                draw();
              },
            },
          },
          item.label,
        ),
      ),
    );
    caption.textContent = describe(selected);
    const source = view === 'mine' ? mine : analysis?.picture;
    if (!source || !analysis || !ctx) return;
    const { classes } = analysis;
    const data = new Uint8ClampedArray(source.data);
    if (selected >= 0) {
      for (let i = 0; i < classes.length; i++) {
        if (classes[i] !== PAPER && symbols[classes[i]] === selected) continue;
        for (let k = 0; k < 3; k++) data[i * 4 + k] = data[i * 4 + k] * (1 - FADE_SHARE) + FADE[k] * FADE_SHARE;
      }
    }
    ctx.putImageData(new ImageData(data, width, height), 0, 0);
    large?.redraw();
  }

  /** «Значок 6, маркер 221: 12 % картинки». */
  function describe(index: number): string {
    if (index < 0 || !code) return 'Нажмите на цвет на картинке или в списке.';
    const share = shareOf(reference, index) * 100;
    const size = share >= 1 ? `${Math.round(share)} % картинки` : share >= 0.1 ? 'меньше 1 % картинки' : 'на картинке его почти нет';
    return `Значок ${code.legend[index].symbol}, маркер ${code.picks[index].markerNumber ?? '—'}: ${size}.`;
  }

  /** Значок под точкой картинки. -1 — там бумага. */
  function indexAt({ x, y }: Point): number {
    if (!analysis) return -1;
    let [best, found] = [REACH + 1, -1];
    for (let dy = -REACH; dy <= REACH; dy++) {
      for (let dx = -REACH; dx <= REACH; dx++) {
        const [px, py] = [Math.floor(x) + dx, Math.floor(y) + dy];
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const index = symbols[analysis.classes[py * width + px]] ?? null;
        const distance = Math.hypot(dx, dy);
        if (index !== null && distance < best) [best, found] = [distance, index];
      }
    }
    return found;
  }

  canvas.addEventListener('click', (event) => {
    const box = canvas.getBoundingClientRect();
    const index = indexAt({ x: ((event.clientX - box.left) / box.width) * width, y: ((event.clientY - box.top) / box.height) * height });
    if (index >= 0) onPick(index);
  });

  async function enlarge(): Promise<void> {
    const before = selected;
    const index = await sheet<number>({ title: 'Картинка крупно' }, (close) => {
      const text = h('p', { class: 'hint', role: 'status' }, 'Нажмите на цвет, чтобы узнать маркер. Приближать можно двумя пальцами.');
      const show = h('button', { class: 'button', type: 'button', hidden: true, on: { click: () => close(selected) } }, 'Показать в списке');
      const shown = new PhotoView({
        picture: { bitmap: canvas, width, height },
        label: 'Картинка страницы',
        onTap: (point) => {
          selected = indexAt(point);
          text.textContent = selected < 0 ? 'Здесь бумага, её не закрашивают.' : describe(selected);
          show.hidden = selected < 0;
          draw();
        },
      });
      large = shown;
      const both = h('div', { class: 'segments whole', role: 'group', 'aria-label': 'Какую картинку показать' });
      const buttons = VIEWS.map((item) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(item.view === view),
            on: {
              click: () => {
                view = item.view;
                buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(VIEWS[i].view === view)));
                draw();
              },
            },
          },
          item.label,
        ),
      );
      fill(both, buttons);
      return h('div', { class: 'stack enlarged' }, both, shown.el, text, show);
    });
    large?.destroy();
    large = null;
    selected = before;
    draw();
    if (index !== undefined) onPick(index);
  }

  async function repaint(): Promise<void> {
    if (!code) return;
    const key = JSON.stringify(markerColors(reference, code));
    if (key === paintedWith) return;
    paintedWith = key;
    const mineTurn = ++turn;
    const wanted = code;
    try {
      const found = await paintWith(await opened, reference, wanted);
      if (mineTurn !== turn) return;
      mine = found;
      draw();
    } catch (error) {
      paintedWith = '';
      console.error('Превью не перекрасилось', error);
    }
  }

  draw();
  return {
    el,
    update: (next, index) => {
      code = next;
      selected = index;
      el.classList.toggle('pinned', index >= 0);
      draw();
      void repaint();
    },
  };
}
