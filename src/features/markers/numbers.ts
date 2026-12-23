/** Сетка номеров карточки поверх измеренных цветов и быстрый ввод номеров. */
import type { Rgb } from '../../core/index.ts';
import type { CardLayout, MarkerSet, StoredMarker } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { sheet, toast } from '../../ui/sheet.ts';
import { css, inkOn, plural } from '../../ui/words.ts';
import { doubts, skipReason } from './cards.ts';
import type { Review, SkipReason } from './cards.ts';

export interface BoardOptions extends Review {
  card: CardLayout;
  set: MarkerSet;
  /** Вырезка с фото: образец с подписью под ним. null — фото нет, карточка уже сохранена. */
  crop: ((cell: number) => HTMLElement) | null;
  /** Номера или решения «добавить» изменились. */
  onChange: () => void;
  /** Человек сам решил, брать ли образец в набор. */
  onSkip?: (cell: number, skip: boolean) => void;
  /** Снять цвет одного маркера отдельно: на образце блик. */
  onMeasure: (number: number) => void;
}

export interface Board {
  el: HTMLElement;
  /** Что ещё не проверено. */
  doubts: () => Map<number, string>;
  /** Пройти по ячейкам подряд, начиная с указанной. */
  edit: (cells: number[], start?: number) => Promise<void>;
}

const WHITE: Rgb = [255, 255, 255];
const CAPTIONS: Record<SkipReason, string> = { unpainted: 'не закрашен', glare: 'блик' };

export function numbersBoard(options: BoardOptions): Board {
  const { card, set, unsure, checked, skipped } = options;
  const el = h('div', { class: 'board' });
  const listDoubts = (): Map<number, string> => doubts(card, set, options);
  const reasonOf = (cell: number): SkipReason | null => skipReason(card.colors?.[cell]?.flags);
  const active = (): number[] => [...card.cells.keys()].filter((i) => !skipped.has(i));
  const where = (cell: number): string => `Ряд ${Math.floor(cell / card.cols) + 1}, место ${(cell % card.cols) + 1}`;
  /** Маркер из набора с тем же номером. Неуверенно прочитанный номер мог совпасть с чужим. */
  const inSet = (cell: number): StoredMarker | undefined => (unsure.has(cell) ? undefined : set.markers.find(({ number }) => number === card.cells[cell]));
  /** Цвет ячейки. Испорченный образец сохранённой карточки могли снять отдельно, тогда верный цвет в наборе. */
  const shown = (cell: number): Rgb => (!options.crop && reasonOf(cell) && inSet(cell)?.rgb) || (card.colors?.[cell]?.rgb ?? WHITE);
  const picture = (cell: number): HTMLElement =>
    options.crop ? options.crop(cell) : h('div', { class: 'cell-swatch', style: { background: css(shown(cell)) } });
  const setSkipped = (cell: number, skip: boolean): void => {
    if (skip) skipped.add(cell);
    else skipped.delete(cell);
    options.onSkip?.(cell, skip);
    options.onChange();
  };

  const render = (): void => {
    const open = listDoubts();
    const taken = active();
    const empty = taken.filter((i) => card.cells[i] === null).length;
    const blank = taken.length > 0 && empty === taken.length;
    fill(
      el,
      summary(taken.length - empty),
      open.size > 0
        ? h(
            'div',
            { class: 'note' },
            blank
              ? 'Осталось ввести номера, которые напечатаны под образцами.'
              : `Проверьте ${plural(open.size, 'номер', 'номера', 'номеров')}: ${open.size === 1 ? 'он обведён' : 'они обведены'}.`,
            h('button', { class: 'link', type: 'button', on: { click: () => void edit([...open.keys()]) } }, blank ? 'Ввести номера' : 'Проверить по одному'),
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
              const rgb = shown(cell);
              if (skipped.has(cell)) return skippedCell(cell, number, rgb);
              return h(
                'button',
                {
                  type: 'button',
                  class: open.has(cell) ? 'cell doubt' : 'cell',
                  style: { background: css(rgb), color: inkOn(rgb) },
                  'aria-label': `${where(cell)}: ${number ?? 'без номера'}${open.has(cell) ? '. Проверьте' : ''}`,
                  on: { click: () => void edit(active(), cell) },
                },
                number ?? '?',
              );
            }),
          ),
        ),
      ),
    );
  };

  /** Что попадёт в набор, а что нет и почему. */
  function summary(count: number): HTMLElement | false {
    const out = { unpainted: 0, glare: 0 };
    for (const cell of skipped) out[reasonOf(cell) ?? 'glare']++;
    const known = [...skipped].filter(inSet).length;
    const samples = (n: number): string => plural(n, 'образец', 'образца', 'образцов');
    if (!options.crop && !skipped.size) return false;
    return h(
      'div',
      { class: 'summary' },
      options.crop && h('p', null, h('strong', null, `Запишем в набор: ${plural(count, 'маркер', 'маркера', 'маркеров')}`)),
      out.unpainted === card.cells.length
        ? h('p', null, 'Все рамки стоят на чистой бумаге. Вернитесь на шаг назад и поправьте точки.')
        : out.unpainted > 0 && h('p', null, `Не закрашено: ${samples(out.unpainted)}. Когда закрасите, снимите карточку ещё раз.`),
      out.glare > 0 && h('p', null, `С бликом: ${samples(out.glare)}. Такой цвет обычно светлее настоящего.`),
      known > 0 && h('p', null, `Из них уже есть в наборе: ${known}. Эти цвета останутся.`),
      skipped.size > 0 && h('p', { class: 'hint' }, out.glare > 0 ? 'Нажмите на образец с бликом, чтобы снять его отдельно.' : 'Если такой образец всё-таки нужен, нажмите на него.'),
    );
  }

  function skippedCell(cell: number, number: number | null, rgb: Rgb): HTMLElement {
    const reason = reasonOf(cell) ?? 'glare';
    // Цвет под бликом неверный, поэтому показываем его бледным.
    const pale = rgb.map((v) => Math.round(255 - (255 - v) * 0.3)) as Rgb;
    const known = inSet(cell);
    const caption = known ? 'уже есть' : CAPTIONS[reason];
    return h(
      'button',
      {
        type: 'button',
        class: 'cell off',
        style: known ? { background: css(known.rgb), color: inkOn(known.rgb) } : { background: reason === 'glare' ? css(pale) : 'transparent' },
        'aria-label': `${where(cell)}: ${number ?? 'без номера'}, ${CAPTIONS[reason]}, ${known ? 'цвет уже есть в наборе' : 'в набор не попадёт'}`,
        on: { click: () => void offer(cell, reason) },
      },
      number,
      h('small', null, caption),
    );
  }

  /** Пропущенный образец можно всё-таки добавить: очень светлый маркер похож на бумагу. */
  async function offer(cell: number, reason: SkipReason): Promise<void> {
    const number = card.cells[cell];
    const answer = await sheet<'add' | 'measure'>({ title: reason === 'glare' ? 'На образце блик' : 'Образец не закрашен' }, (close) => [
      h('p', { class: 'hint' }, `${where(cell)}${number === null ? '' : `, номер ${number}`}`),
      h('div', { class: 'cell-picture' }, picture(cell)),
      h(
        'p',
        null,
        reason === 'glare'
          ? 'Похоже, от краски отразился свет, и цвет получился светлее настоящего. Снимите этот образец отдельно, без прямого света. Если на фото он ровный и не блестит, добавьте его как есть.'
          : 'Здесь похоже на чистую бумагу. Если это очень светлый маркер, добавьте его.',
      ),
      h(
        'div',
        { class: 'stack' },
        reason === 'glare' && h('button', { class: 'button primary', type: 'button', on: { click: () => close('measure') } }, icon('dropper'), 'Измерить отдельно'),
        h(
          'button',
          { class: reason === 'glare' ? 'button' : 'button primary', type: 'button', on: { click: () => close('add') } },
          reason === 'glare' ? 'Всё равно добавить' : 'Это светлый маркер, добавить',
        ),
        h('button', { class: 'button', type: 'button', on: { click: () => close() } }, 'Не добавлять'),
      ),
    ]);
    if (answer === 'measure') await measure(cell);
    if (answer !== 'add') return;
    setSkipped(cell, false);
    render();
    if (number === null) await edit([cell]);
    else toast(`Маркер ${number} попадёт в набор`);
  }

  async function measure(cell: number): Promise<void> {
    if (card.cells[cell] === null) await edit([cell]);
    const number = card.cells[cell];
    if (number === null) return;
    // Номер человек только что видел рядом с образцом.
    unsure.delete(cell);
    checked.add(cell);
    options.onMeasure(number);
  }

  async function edit(list: number[], start = list[0]): Promise<void> {
    if (!list.length) return;
    const cells = [...list];
    let place = Math.max(0, cells.indexOf(start));
    await sheet<void>({ title: 'Номер под образцом', place: 'top' }, (close) => {
      const caption = h('p', { class: 'hint' });
      const sample = h('div', { class: 'cell-picture' });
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
      const skip = h('button', { class: 'link', type: 'button', on: { click: leaveOut } }, 'Не добавлять в набор');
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
        caption.textContent = where(at);
        fill(sample, picture(at));
        skip.hidden = reasonOf(at) === null;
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
      function leaveOut(): void {
        setSkipped(cell(), true);
        cells.splice(place, 1);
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
        caption,
        sample,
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
        skip,
      );
    });
    render();
  }

  render();
  return { el, doubts: listDoubts, edit };
}
