/** Сетка номеров карточки поверх измеренных цветов и быстрый ввод номеров. */
import type { Rgb } from '../../core/index.ts';
import type { CardLayout, MarkerSet } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { sheet } from '../../ui/sheet.ts';
import { css, inkOn, plural } from '../../ui/words.ts';
import { doubts } from './cards.ts';

export interface BoardOptions {
  card: CardLayout;
  set: MarkerSet;
  unsure: Set<number>;
  checked: Set<number>;
  /** Вырезка с фото: образец с подписью под ним. null — фото нет. */
  crop: ((cell: number) => HTMLElement) | null;
  /** Номера изменились. */
  onChange: () => void;
}

export interface Board {
  el: HTMLElement;
  /** Что ещё не проверено. */
  doubts: () => Map<number, string>;
  /** Пройти по ячейкам подряд, начиная с указанной. */
  edit: (cells: number[], start?: number) => Promise<void>;
}

const WHITE: Rgb = [255, 255, 255];

export function numbersBoard(options: BoardOptions): Board {
  const { card, set, unsure, checked } = options;
  const el = h('div', { class: 'board' });
  const listDoubts = (): Map<number, string> => doubts(card, set, unsure, checked);

  const render = (): void => {
    const open = listDoubts();
    const empty = card.cells.filter((number) => number === null).length;
    fill(
      el,
      open.size > 0
        ? h(
            'div',
            { class: 'note' },
            empty === card.cells.length
              ? 'Осталось ввести номера, которые напечатаны под образцами.'
              : `Проверьте ${plural(open.size, 'номер', 'номера', 'номеров')}: они обведены.`,
            h('button', { class: 'link', type: 'button', on: { click: () => void edit([...open.keys()]) } }, empty === card.cells.length ? 'Ввести номера' : 'Проверить по одному'),
          )
        : h(
            'p',
            { class: 'hint' },
            empty > 0 && `Без номера: ${empty}. Такие образцы в набор не попадут. `,
            'Чтобы исправить номер, нажмите на него.',
          ),
      Array.from({ length: card.rows }, (_, row) =>
        h(
          'section',
          null,
          h('h3', null, `Ряд ${row + 1}`),
          h(
            'div',
            { class: 'board-row' },
            card.cells.slice(row * card.cols, (row + 1) * card.cols).map((number, col) => {
              const cell = row * card.cols + col;
              const rgb = card.colors?.[cell]?.rgb ?? WHITE;
              return h(
                'button',
                {
                  type: 'button',
                  class: open.has(cell) ? 'cell doubt' : 'cell',
                  style: { background: css(rgb), color: inkOn(rgb) },
                  'aria-label': `Ряд ${row + 1}, место ${col + 1}: ${number ?? 'без номера'}${open.has(cell) ? '. Проверьте' : ''}`,
                  on: { click: () => void edit(card.cells.map((_, i) => i), cell) },
                },
                number ?? '?',
              );
            }),
          ),
        ),
      ),
    );
  };

  async function edit(cells: number[], start = cells[0]): Promise<void> {
    let place = Math.max(0, cells.indexOf(start));
    await sheet<void>({ title: 'Номер под образцом', place: 'top' }, (close) => {
      const where = h('p', { class: 'hint' });
      const picture = h('div', { class: 'cell-picture' });
      const reason = h('p', { class: 'problem', role: 'status' });
      const input = h('input', {
        type: 'text',
        inputmode: 'numeric',
        pattern: '[0-9]*',
        maxlength: '4',
        autocomplete: 'off',
        enterkeyhint: 'next',
        class: 'number-input',
        'aria-label': 'Номер маркера',
      });
      const back = h('button', { class: 'button', type: 'button', on: { click: () => move(-1) } }, icon('back'), 'Назад');
      const next = h('button', { class: 'button primary', type: 'submit' }, 'Дальше');
      const series = h('button', { class: 'button', type: 'button', on: { click: fillRow } });

      const cell = (): number => cells[place];
      const write = (at: number, number: number | null): void => {
        if (card.cells[at] === number) return;
        card.cells[at] = number;
        // Название относилось к прежнему номеру.
        if (card.names) card.names[at] = null;
        options.onChange();
      };
      /** Последовательность номеров до конца ряда: на карточках они часто идут подряд. */
      const rest = (): number => card.cols - 1 - (cell() % card.cols);

      function show(): void {
        const at = cell();
        where.textContent = `Ряд ${Math.floor(at / card.cols) + 1}, место ${(at % card.cols) + 1}`;
        const rgb = card.colors?.[at]?.rgb ?? WHITE;
        fill(picture, options.crop ? options.crop(at) : h('div', { class: 'cell-swatch', style: { background: css(rgb) } }));
        input.value = String(card.cells[at] ?? '');
        reason.textContent = listDoubts().get(at) ?? '';
        back.disabled = place === 0;
        next.textContent = place === cells.length - 1 ? 'Готово' : 'Дальше';
        hint();
        input.focus();
        input.select();
      }
      function hint(): void {
        const number = Number(input.value);
        // Только если дальше ещё пусто: уже введённые номера случайно не затрутся.
        series.hidden = !/^\d{3}$/.test(input.value) || rest() === 0 || card.cells[cell() + 1] !== null;
        series.textContent = `Дальше по порядку: ${number + 1}…${number + rest()} до конца ряда`;
      }
      function accept(): void {
        const at = cell();
        write(at, /^\d+$/.test(input.value) ? Number(input.value) : null);
        checked.add(at);
        unsure.delete(at);
      }
      function move(step: number): void {
        accept();
        place += step;
        if (place >= cells.length) close();
        else show();
        render();
      }
      function fillRow(): void {
        const from = Number(input.value);
        accept();
        const [at, count] = [cell(), rest()];
        for (let k = 1; k <= count; k++) {
          write(at + k, from + k);
          checked.add(at + k);
          unsure.delete(at + k);
        }
        // Следующая ячейка — уже за концом ряда.
        while (place < cells.length && cells[place] <= at + count) place++;
        if (place >= cells.length) close();
        else show();
        render();
      }

      input.addEventListener('input', () => {
        const digits = input.value.replace(/\D/g, '');
        if (digits !== input.value) input.value = digits;
        hint();
        // Номера трёхзначные: после третьей цифры переходим дальше сами, если номер не повторяется.
        const repeated = card.cells.some((number, i) => i !== cell() && number === Number(digits));
        if (digits.length === 3 && repeated) reason.textContent = 'Такой номер уже стоит на этой карточке';
        else if (digits.length === 3 && place < cells.length - 1) move(1);
        else reason.textContent = '';
      });
      // Панель ещё не показана: заполняем после открытия, чтобы сработал фокус.
      queueMicrotask(show);

      return h(
        'form',
        {
          class: 'stack',
          on: {
            submit: (event) => {
              event.preventDefault();
              move(1);
            },
          },
        },
        where,
        picture,
        input,
        reason,
        h('div', { class: 'pair-buttons' }, back, next),
        series,
        h(
          'button',
          {
            class: 'link',
            type: 'button',
            on: {
              click: () => {
                input.value = '';
                move(1);
              },
            },
          },
          'Номера не видно, пропустить',
        ),
      );
    });
    render();
  }

  render();
  return { el, doubts: listDoubts, edit };
}
