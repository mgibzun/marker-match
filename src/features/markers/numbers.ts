/** Сетка номеров карточки поверх измеренных цветов и быстрый ввод номеров. */
import type { Rgb } from '../../core/index.ts';
import type { CardLayout, MarkerSet, StoredMarker } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { sheet, toast } from '../../ui/sheet.ts';
import { css, inkOn, plural } from '../../ui/words.ts';
import { apartMarker, doubts, skipReason } from './cards.ts';
import type { Review, SkipReason } from './cards.ts';

export interface BoardOptions extends Review {
  card: CardLayout;
  set: MarkerSet;
  /** Карточка ещё не сохранена: цвета в набор только попадут. */
  draft: boolean;
  /** Вырезка с фото: образец с подписью под ним и место, где снят цвет. null — фото уже закрыто. */
  picture: (cell: number) => HTMLElement | null;
  /** Номера или решения «добавить» изменились. */
  onChange: () => void;
  /** Человек сам решил, брать ли образец в набор. */
  onSkip?: (cell: number, skip: boolean) => void;
  /** Измерить один образец: выбрать другое место на том же фото (move) или снять заново (shoot). */
  onMeasure: (cell: number, how: Remeasure) => void;
}

export type Remeasure = 'move' | 'shoot';

export interface Board {
  el: HTMLElement;
  /** Что ещё не проверено. */
  doubts: () => Map<number, string>;
  /** Пройти по ячейкам подряд, начиная с указанной. */
  edit: (cells: number[], start?: number) => Promise<void>;
  /** Прокрутить к ячейке. */
  reveal: (cell: number) => void;
}

const WHITE: Rgb = [255, 255, 255];
const CAPTIONS: Record<SkipReason, string> = { unpainted: 'не закрашен', glare: 'блик', broken: 'не работает', apart: 'отдельно' };

export function numbersBoard(options: BoardOptions): Board {
  const { card, set, unsure, checked, skipped } = options;
  const el = h('div', { class: 'board' });
  const listDoubts = (): Map<number, string> => doubts(card, set, options);
  const reasonOf = (cell: number): SkipReason | null => skipReason(card, cell, set, unsure);
  const active = (): number[] => [...card.cells.keys()].filter((i) => !skipped.has(i));
  const where = (cell: number): string => `Ряд ${Math.floor(cell / card.cols) + 1}, место ${(cell % card.cols) + 1}`;
  /** Маркер из набора с тем же номером. Неуверенно прочитанный номер мог совпасть с чужим. */
  const inSet = (cell: number): StoredMarker | undefined =>
    apartMarker(card, cell, set) ?? (unsure.has(cell) ? undefined : set.markers.find(({ number }) => number === card.cells[cell]));
  /** Цвет ячейки. Испорченный образец сохранённой карточки могли снять отдельно, тогда верный цвет в наборе. */
  const shown = (cell: number): Rgb => (!options.draft && reasonOf(cell) && inSet(cell)?.rgb) || (card.colors?.[cell]?.rgb ?? WHITE);
  /** Фото образца рядом с тем цветом, который с него получился. */
  const compare = (cell: number): HTMLElement => {
    const photo = options.picture(cell);
    const color = h('div', { class: 'cell-swatch', style: { background: css(shown(cell)) } });
    return h(
      'div',
      { class: photo ? 'compare' : 'compare alone' },
      photo && h('figure', null, photo, h('figcaption', null, 'На фото')),
      h('figure', null, color, h('figcaption', null, 'Измерено')),
    );
  };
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
            'Нажмите на образец, чтобы сверить цвет с фото или исправить номер.',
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
                  'data-cell': cell,
                  style: { background: css(rgb), color: inkOn(rgb) },
                  'aria-label': `${where(cell)}: ${number ?? 'без номера'}${open.has(cell) ? '. Проверьте' : ''}`,
                  on: { click: () => void edit(active(), cell, true) },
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
    /** Номера образцов, пропущенных по этой причине. */
    const named = (reason: SkipReason): number[] => [...skipped].flatMap((cell) => (reasonOf(cell) === reason ? (card.cells[cell] ?? inSet(cell)?.number ?? []) : []));
    const [broken, apart] = [named('broken'), named('apart')];
    const out = { unpainted: 0, glare: 0, broken: 0, apart: 0 };
    for (const cell of skipped) out[reasonOf(cell) ?? 'glare']++;
    const spoiled = [...skipped].filter((cell) => ['unpainted', 'glare'].includes(reasonOf(cell) ?? 'glare'));
    const known = spoiled.filter(inSet).length;
    const samples = (n: number): string => plural(n, 'образец', 'образца', 'образцов');
    if (!options.draft && !skipped.size) return false;
    return h(
      'div',
      { class: 'summary' },
      options.draft && h('p', null, h('strong', null, `Запишем в набор: ${plural(count, 'маркер', 'маркера', 'маркеров')}`)),
      out.unpainted === card.cells.length
        ? h('p', null, 'Все рамки стоят на чистой бумаге. Вернитесь на шаг назад и поправьте точки.')
        : out.unpainted > 0 && h('p', null, `Не закрашено: ${samples(out.unpainted)}. Когда закрасите, снимите карточку ещё раз.`),
      out.glare > 0 && h('p', null, `С бликом: ${samples(out.glare)}. Такой цвет обычно светлее настоящего.`),
      known > 0 && h('p', null, `Из них уже есть в наборе: ${known}. Эти цвета останутся.`),
      broken.length > 0 && h('p', null, broken.length > 1 ? `Маркеры ${broken.join(', ')} не работают, закрашивать их не нужно.` : `Маркер ${broken[0]} не работает, закрашивать его не нужно.`),
      apart.length > 0 &&
        h(
          'p',
          null,
          apart.length > 1
            ? `Маркеры ${apart.join(', ')} измерены отдельно: их образцы здесь закрашены другой краской.`
            : `Маркер ${apart[0]} измерен отдельно: его образец здесь закрашен другой краской.`,
        ),
      spoiled.length > 0 && h('p', { class: 'hint' }, out.glare > 0 ? 'Нажмите на образец с бликом: можно выбрать место без блика или перефоткать.' : 'Если такой образец всё-таки нужен, нажмите на него.'),
    );
  }

  function skippedCell(cell: number, number: number | null, rgb: Rgb): HTMLElement {
    const reason = reasonOf(cell) ?? 'glare';
    // Цвет под бликом неверный, поэтому показываем его бледным.
    const pale = rgb.map((v) => Math.round(255 - (255 - v) * 0.3)) as Rgb;
    const known = inSet(cell);
    const label = number ?? known?.number;
    const caption = known && reason !== 'apart' ? 'уже есть' : CAPTIONS[reason];
    return h(
      'button',
      {
        type: 'button',
        class: 'cell off',
        style: known ? { background: css(known.rgb), color: inkOn(known.rgb) } : { background: reason === 'glare' ? css(pale) : 'transparent' },
        'aria-label': `${where(cell)}: ${label ?? 'без номера'}, ${reason === 'apart' ? 'измерен отдельно' : CAPTIONS[reason]}, ${known ? 'цвет уже есть в наборе' : 'в набор не попадёт'}`,
        'data-cell': cell,
        on: { click: () => void edit([cell], cell, true) },
      },
      label,
      h('small', null, caption),
    );
  }

  /** Почему образец пропущен и что с ним можно сделать. */
  function explain(cell: number): string | null {
    const reason = skipped.has(cell) ? reasonOf(cell) : null;
    if (!reason) return null;
    if (reason === 'apart') return `Этот образец закрашен другой краской, поэтому маркер ${inSet(cell)?.number} измерен отдельно. С карточки его цвет не берём.`;
    const outcome = inSet(cell) ? 'в наборе останется прежний' : 'в набор он не попадёт';
    if (reason === 'broken') return `Этот маркер не работает: ${outcome}. Если купили новый, образец можно добавить.`;
    return reason === 'glare' ? `Похоже на блик: цвет светлее настоящего, ${outcome}.` : `Похоже на чистую бумагу. Такой цвет не нужен: ${outcome}.`;
  }

  /**
   * Окно образца. Проверка номеров идёт подряд, с клавиатурой наготове.
   * look — человек нажал на образец сам: сначала цвет и фото, клавиатура их не закрывает.
   */
  async function edit(list: number[], start = list[0], look = false): Promise<void> {
    if (!list.length) return;
    const cells = [...list];
    let place = Math.max(0, cells.indexOf(start));
    const measure = await sheet<{ cell: number; how: Remeasure }>({ title: look ? 'Образец' : 'Номер под образцом', place: 'top' }, (close) => {
      const caption = h('p', { class: 'hint' });
      const sample = h('div');
      const note = h('p', { class: 'note' });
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
      const steps = h('div', { class: 'pair-buttons' }, back, next);
      const add = h('button', { class: 'button', type: 'button', on: { click: include } });
      const skip = h('button', { class: 'link', type: 'button', on: { click: leaveOut } }, 'Не добавлять в набор');
      const series = h('button', { class: 'button', type: 'button', on: { click: fillRow } });
      const another = h('button', { class: 'button', type: 'button', on: { click: () => remeasure('move') } }, 'Выбрать другое место');
      const again = h('button', { class: 'button', type: 'button', on: { click: () => remeasure('shoot') } }, icon('camera'), 'Перефоткать');

      const cell = (): number => cells[place];
      const write = (at: number, number: number | null): void => {
        if (card.cells[at] === number) return;
        card.cells[at] = number;
        // Название относилось к прежнему номеру.
        if (card.names) card.names[at] = null;
        options.onChange();
      };
      /** Проверенный номер. Образец нерабочего маркера пропускается сам, а с исправленным номером возвращается. */
      const settle = (at: number, number: number | null): void => {
        const before = reasonOf(at);
        write(at, number);
        // У пропущенного образца номер не обязателен: пустой ещё спросим, если его решат добавить.
        if (!skipped.has(at) || number !== null) {
          checked.add(at);
          unsure.delete(at);
        }
        const after = reasonOf(at);
        if (after === before) return;
        if (after === 'broken') skipped.add(at);
        else if (after === null && (before === 'broken' || before === 'apart')) skipped.delete(at);
      };
      const typed = (): number | null => (/^\d+$/.test(input.value) ? Number(input.value) : null);
      const isApart = (): boolean => skipped.has(cell()) && reasonOf(cell()) === 'apart';
      /** Последовательность номеров до конца ряда: на карточках они часто идут подряд. */
      const rest = (): number => card.cols - 1 - (cell() % card.cols);

      function show(): void {
        const at = cell();
        const number = card.cells[at] ?? (isApart() ? inSet(at)?.number : null) ?? null;
        caption.textContent = where(at);
        const pair = compare(at);
        fill(sample, pair);
        another.hidden = pair.classList.contains('alone');
        // Пока карточка не сохранена, мерить на ней чужую краску незачем.
        measuring.hidden = options.draft && isApart();
        note.textContent = explain(at) ?? '';
        note.hidden = !note.textContent;
        add.hidden = !skipped.has(at);
        add.textContent = reasonOf(at) === 'unpainted' ? 'Это светлый маркер, добавить' : 'Всё равно добавить';
        skip.hidden = skipped.has(at) || reasonOf(at) === null;
        input.value = String(number ?? '');
        reason.textContent = listDoubts().get(at) ?? '';
        back.hidden = cells.length === 1;
        steps.classList.toggle('single', back.hidden);
        back.disabled = place === 0;
        next.textContent = place === cells.length - 1 ? 'Готово' : 'Дальше';
        hint();
        // На телефоне клавиатура закрыла бы фото и кнопки, поэтому без нужды её не открываем.
        if (look && number !== null && document.activeElement !== input && matchMedia('(pointer: coarse)').matches) return;
        input.focus();
        input.select();
      }
      function hint(): void {
        const number = Number(input.value);
        // Только если дальше ещё пусто: уже введённые номера случайно не затрутся.
        series.hidden = cells.length === 1 || !/^\d{3}$/.test(input.value) || rest() === 0 || card.cells[cell() + 1] !== null;
        series.textContent = `Дальше по порядку: ${number + 1}…${number + rest()} до конца ряда`;
      }
      function accept(): void {
        // Номер отдельно измеренного маркера здесь только показан: с ним пересъёмка взяла бы цвет чужой краски.
        if (isApart() && typed() === inSet(cell())?.number) return;
        settle(cell(), typed());
      }
      function leave(): void {
        if (place >= cells.length) close();
        else show();
        render();
      }
      function move(step: number): void {
        accept();
        place += step;
        leave();
      }
      function needNumber(): boolean {
        if (card.cells[cell()] !== null) return false;
        reason.textContent = 'Сначала впишите номер, он напечатан под образцом';
        input.focus();
        return true;
      }
      function include(): void {
        const at = cell();
        settle(at, typed());
        if (needNumber()) return;
        setSkipped(at, false);
        toast(`Маркер ${card.cells[at]} попадёт в набор`);
        place++;
        leave();
      }
      function leaveOut(): void {
        setSkipped(cell(), true);
        cells.splice(place, 1);
        leave();
      }
      function remeasure(how: Remeasure): void {
        accept();
        // Цвет сохранённой карточки записывается сразу в набор, а там без номера нельзя.
        if (!options.draft && !isApart() && needNumber()) return;
        close({ cell: cell(), how });
      }
      function fillRow(): void {
        const from = Number(input.value);
        accept();
        const [at, count] = [cell(), rest()];
        for (let k = 1; k <= count; k++) settle(at + k, from + k);
        // Следующая ячейка — уже за концом ряда.
        while (place < cells.length && cells[place] <= at + count) place++;
        leave();
      }

      input.addEventListener('input', () => {
        const digits = input.value.replace(/\D/g, '');
        if (digits !== input.value) input.value = digits;
        hint();
        // Номера трёхзначные: после третьей цифры переходим дальше сами, если номер не повторяется.
        const repeated = card.cells.some((number, i) => i !== cell() && number === Number(digits));
        // Исправляют один номер — дальше не перескакиваем.
        const onward = place < cells.length - 1 && (!look || card.cells[cell()] === null);
        if (digits.length === 3 && repeated) reason.textContent = 'Такой номер уже стоит на этой карточке';
        else if (digits.length === 3 && onward) move(1);
        else reason.textContent = '';
      });
      // Панель ещё не показана: заполняем после открытия, чтобы сработал фокус.
      queueMicrotask(show);

      const number = [input, reason];
      const measuring = h('div', { class: 'pair-buttons even' }, another, again);
      const unseen = h(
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
      );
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
        note,
        look ? [measuring, add, number, series, steps, skip] : [number, steps, series, measuring, add, unseen, skip],
      );
    });
    render();
    if (measure) options.onMeasure(measure.cell, measure.how);
  }

  render();
  return {
    el,
    doubts: listDoubts,
    edit,
    reveal: (cell) => el.querySelector(`[data-cell="${cell}"]`)?.scrollIntoView({ block: 'center' }),
  };
}
