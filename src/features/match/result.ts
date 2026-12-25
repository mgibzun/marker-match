/** Экран «Готовый код»: какой маркер для какого значка. Общий для нового подбора и сохранённой страницы. */
import { go, refresh } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import { DEFAULT_MODEL } from '../../ai/index.ts';
import { srgbToLab } from '../../core/index.ts';
import type { MatchMode } from '../../core/index.ts';
import { loadDraft, loadSet, saveDraft } from '../../storage/db.ts';
import { loadSettings, saveSettings } from '../../storage/settings.ts';
import { SET_SIZE } from '../../storage/types.ts';
import type { PageCode, StoredPick } from '../../storage/types.ts';
import { fill, h } from '../../ui/dom.ts';
import type { Child } from '../../ui/dom.ts';
import { icon } from '../../ui/icons.ts';
import { busy, menu, oops, toast } from '../../ui/sheet.ts';
import type { MenuItem } from '../../ui/sheet.ts';
import { css, gradeOf, listed, plural, SMART_COST } from '../../ui/words.ts';
import { savePageAs } from '../library/save.ts';
import { hasKey, smartObstacle } from '../photo/recognize.ts';
import { hasWork } from './check.ts';
import { choose, release, rematch, SPARES } from './matching.ts';
import { previewBox } from './preview.ts';
import { applySmart, findJob, finishJob, startSmart, swapSmart } from './smart.ts';
import type { SmartAnswer } from './smart.ts';
import { colorStrip } from './strip.ts';
import { DRAFT_ID } from './target.ts';

const MODES: { mode: MatchMode; label: string; hint: string }[] = [
  { mode: 'harmony', label: 'Оттенки сочетаются', hint: 'Обычный подбор: похожие цвета выбираются вместе, у каждого значка свой маркер' },
  { mode: 'unique', label: 'Разные маркеры', hint: 'Каждый цвет сам по себе, но маркеры не повторяются' },
  { mode: 'nearest', label: 'Самый близкий', hint: 'Ближайший маркер к каждому цвету, один маркер может достаться нескольким значкам' },
];

export interface CodeScreenOptions {
  code: PageCode;
  title: string;
  tab: Screen['tab'];
  back: string;
  /** Записать исправленный код. */
  save: (code: PageCode) => Promise<void>;
  /** 'draft' или идентификатор страницы: сюда возвращаются со съёмки образца. */
  id: string;
  /** Под этим именем идёт умный подбор. У каждого нового подбора оно своё. */
  jobId: string;
  /** Запустить умный подбор самим: код только что подобран. */
  wantSmart?: boolean;
  /** settled — дождаться умного подбора, если он ещё идёт. */
  footer?: (settled: () => Promise<void>) => Child;
  menu?: MenuItem[];
}

/** Новый подбор, ещё не сохранённый в библиотеку. */
export async function draftScreen(): Promise<Screen | string> {
  const draft = await loadDraft();
  if (!draft) return '/match';
  // Служебные поля остаются у черновика: попав в код, wantSmart запускал бы платный запрос при каждом открытии.
  const { createdAt, wantSmart, ...code } = draft;
  let latest: PageCode = code;
  return codeScreen({
    code,
    title: code.fromBook ? `Готовый код, стр. ${code.fromBook.page}` : 'Готовый код',
    tab: 'match',
    // У страницы по номеру проверки не было, а разобранное фото могло остаться от прежнего подбора.
    back: hasWork() && !code.fromBook ? '/match/check' : '/match',
    save: async (next) => {
      latest = next;
      await saveDraft({ ...next, createdAt });
    },
    id: DRAFT_ID,
    jobId: `${DRAFT_ID} ${createdAt}`,
    wantSmart,
    footer: (settled) =>
      h(
        'button',
        {
          class: 'button primary',
          type: 'button',
          on: {
            click: () => {
              void settled()
                .then(() => savePageAs(latest))
                .then(async (page) => {
                  if (!page) return;
                  await saveDraft(null);
                  toast('Сохранено в библиотеку');
                  go(`/library/page/${page.id}`, { replace: true });
                });
            },
          },
        },
        'Сохранить',
      ),
  });
}

export async function codeScreen(options: CodeScreenOptions): Promise<Screen> {
  let { code } = options;
  const { markers } = await loadSet();
  let opened = -1;
  /** Что изменил последний пересчёт: порядковый номер значка → прежний маркер. */
  let changed = new Map<number, number | null>();
  let light = loadSettings().codeOrder === 'light';
  const body = h('div', { class: 'code' });
  const preview = code.reference && previewBox(code.reference, (index) => select(index));

  /** Изменения идут по одному: ответ умного подбора может прийти посреди замены маркера. */
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => (queue = queue.then(work, work));

  /* ---------- Умный подбор ---------- */

  type Job = NonNullable<ReturnType<typeof findJob>>;
  let alive = true;
  let job: Job | null = null;
  /** Пока ответ не показан. */
  let following: Promise<void> = Promise.resolve();
  /** Почему показан обычный подбор. */
  let why: string | null = null;

  const follow = (next: Job): void => {
    job = next;
    why = null;
    following = next.answer.then(({ value, reason }) => {
      // Ушли с экрана: ответ подождёт, пока вернутся.
      if (!alive || job !== next) return undefined;
      finishJob(options.jobId, next);
      return inTurn(async () => {
        job = null;
        why = reason ?? 'умный вы остановили.';
        if (value) await showSmart(value);
        else render();
      });
    });
  };
  const showSmart = async (answer: SmartAnswer): Promise<void> => {
    const before = code;
    try {
      code = await applySmart(code, markers, answer);
      await options.save(code);
    } catch (error) {
      code = before;
      render();
      oops('Умный подбор готов, но записать его не получилось.', error);
      return;
    }
    changed = changes(before, code);
    render();
    toast(changed.size ? `Умный подбор готов. Изменилось: ${plural(changed.size, 'маркер', 'маркера', 'маркеров')}` : 'Умный подбор готов: обычный его устроил');
  };
  const runSmart = (): void => {
    if (!code.reference) return;
    follow(startSmart(options.jobId, code, code.reference, markers));
    render();
  };
  const settled = async (): Promise<void> => {
    const waiting = job;
    if (waiting) await busy('Умный подбор ещё идёт…', () => following, { label: 'Сохранить, не дожидаясь', run: waiting.stop });
    await queue;
  };

  /** Пересчитать код, показать и записать. Прежний можно вернуть. */
  const change = (work: () => Promise<PageCode>, message: (before: PageCode, after: PageCode) => string): Promise<void> =>
    inTurn(() => replace(work, message));
  const replace = async (work: () => Promise<PageCode>, message: (before: PageCode, after: PageCode) => string): Promise<void> => {
    if (!markers.length) {
      toast('В наборе нет маркеров, подбирать не из чего');
      return;
    }
    const before = code;
    try {
      code = await busy('Подбираю…', work);
      await options.save(code);
    } catch (error) {
      code = before;
      oops('Не получилось. Попробуйте ещё раз.', error);
      return;
    }
    changed = changes(before, code);
    render();
    // От светлых к тёмным: с новым маркером строка могла уехать.
    if (light) showRow();
    toast(message(before, code), {
      label: 'Вернуть',
      run: () => {
        code = before;
        changed = new Map();
        render();
        // Экран уже сменился: показанное там должно совпасть с тем, что записано.
        options.save(code).then(() => (alive ? undefined : refresh())).catch((error: unknown) => oops('Не получилось записать изменение.', error));
      },
    });
  };

  const pick = (index: number, number: number): Promise<void> =>
    change(() => choose(code, markers, index, number), (before, after) => describe(before, after, index));

  const again = (mode?: MatchMode): Promise<void> =>
    change(() => rematch(code, markers, mode), (before, after) => {
      const { size } = changes(before, after);
      return size ? `Изменилось: ${plural(size, 'маркер', 'маркера', 'маркеров')}` : 'Маркеры остались те же';
    });

  /** Открыть строку значка: его цвет выделяется и на картинке. */
  const select = (index: number): void => {
    opened = index;
    render();
    showRow();
  };
  function showRow(): void {
    const row = body.querySelector<HTMLElement>('.row.open');
    if (!row) return;
    // Картинка закреплена вверху экрана: строка не должна уехать под неё.
    row.style.scrollMarginTop = `${(preview?.el.offsetHeight ?? 0) + 8}px`;
    row.scrollIntoView({ block: 'nearest' });
  }

  function render(): void {
    const { legend, picks, mode, thumbnail, palette, fromBook } = code;
    const owner = new Map(picks.map(({ markerNumber }, i) => [markerNumber, i]));
    const symbolsOf = (indexes: number[]): string => listed(indexes.map((i) => legend[i].symbol));
    const order = light ? lightFirst(code) : picks.map((_, index) => ({ index, step: null }));
    fill(
      body,
      preview?.el,
      !preview && (thumbnail ? h('img', { class: 'photo-strip', src: thumbnail, alt: 'Полоска цветов с фото' }) : colorStrip(legend, true)),
      fromBook && h('p', { class: 'hint' }, 'Цвета страницы взяты из файла, а не сняты с бумаги. Перед большим участком попробуйте маркер на полях.'),
      markers.length > 0 &&
        markers.length < SET_SIZE / 2 &&
        h('p', { class: 'note' }, `В наборе пока ${plural(markers.length, 'маркер', 'маркера', 'маркеров')} из ${SET_SIZE}. Добавьте остальные карточки, и совпадения станут точнее.`),
      mode !== 'harmony' && h('p', { class: 'hint' }, `Способ подбора: ${MODES.find((item) => item.mode === mode)?.label.toLowerCase()}`),
      smartBlock(),
      picks.length > 1 && orderSwitch(),
      light && h('p', { class: 'hint' }, 'Сначала самые светлые маркеры, в конце самые тёмные.'),
      h(
        'ol',
        { class: 'rows' },
        order.map(({ index: i, step }) => {
          const item = picks[i];
          const open = i === opened;
          const toggle = (): void => {
            if (open) {
              opened = -1;
              render();
            } else select(i);
          };
          return h(
            'li',
            { class: ['row', open && 'open', changed.has(i) && 'changed'].filter(Boolean).join(' ') },
            h(
              'button',
              { type: 'button', class: 'row-main', 'aria-expanded': String(open), on: { click: toggle } },
              h('span', { class: 'sign' }, light && step !== null && h('small', null, `шаг ${step}`), legend[i].symbol),
              h('span', { class: 'swatch', style: { background: css(legend[i].rgb) }, title: 'Цвет на странице' }),
              icon('arrow'),
              h('span', { class: 'swatch', style: { background: colorOf(code, item.markerNumber) }, title: 'Цвет маркера' }),
              h('span', { class: 'number' }, item.markerNumber ?? '—', item.locked && icon('lock')),
              item.deltaE === null ? h('span', { class: 'score' }, 'нет маркера') : score(item.deltaE),
            ),
            remark(item, symbolsOf, code.smart?.shown === true, changed.get(i)),
            reasonOf(i) && h('p', { class: 'remark why' }, reasonOf(i)),
            open && details(item, i),
          );
        }),
      ),
    );
    preview?.update(code, opened);

    /** Почему Claude выбрал этот маркер. Если маркер уже заменили, причина не показывается. */
    function reasonOf(index: number): string {
      const choice = code.smart?.shown ? code.smart.chosen[index] : undefined;
      return choice && choice.markerNumber === picks[index].markerNumber ? choice.reason : '';
    }

    function smartBlock(): Child {
      const { smart, reference } = code;
      if (!markers.length) return null;
      if (job) {
        return h(
          'div',
          { class: 'summary' },
          h('div', { class: 'waiting', role: 'status' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', null, 'Claude смотрит на картинку целиком и подбирает маркеры, обычно это полминуты. Пока показан обычный подбор.')),
          h('button', { class: 'link', type: 'button', on: { click: job.stop } }, 'Не ждать'),
        );
      }
      if (smart) {
        const option = (label: string, shown: boolean): HTMLElement =>
          h('button', { type: 'button', 'aria-pressed': String(shown === smart.shown), on: { click: () => shown !== smart.shown && void swap() } }, label);
        return [
          h('div', { class: 'segments whole', role: 'group', 'aria-label': 'Чей подбор показать' }, option('Умный подбор', true), option('Обычный', false)),
          smart.shown && smart.note && h('p', { class: 'summary' }, smart.note),
        ];
      }
      if (!reference) {
        return h(
          'div',
          { class: 'summary' },
          h('p', null, 'Показан обычный подбор: для умного нужен цветной образец страницы. По нему вы и сами увидите заранее, как получится.'),
          h('a', { class: 'button', href: `#/match/reference/${options.id}` }, icon('image'), 'Добавить образец для превью'),
        );
      }
      const obstacle = smartObstacle();
      if (obstacle) {
        return h(
          'div',
          { class: 'summary' },
          h('p', null, `Показан обычный подбор: ${obstacle.reason}`),
          obstacle.noKey && h('a', { class: 'link', href: '#/settings' }, 'Открыть настройки'),
        );
      }
      return h(
        'div',
        { class: 'summary' },
        h('p', null, why ? `Показан обычный подбор: ${why}` : 'Показан обычный подбор: он знает только полоску. Claude может посмотреть на картинку целиком.'),
        h('button', { class: 'button primary', type: 'button', on: { click: runSmart } }, 'Подобрать по всей картинке'),
        h('p', { class: 'hint' }, loadSettings().model === DEFAULT_MODEL ? `Это ${SMART_COST}.` : 'Это платный запрос, идёт около полминуты.'),
      );
    }

    function orderSwitch(): HTMLElement {
      const option = (label: string, value: boolean): HTMLElement =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(value === light),
            on: {
              click: () => {
                light = value;
                saveSettings({ codeOrder: light ? 'light' : 'symbols' });
                render();
              },
            },
          },
          label,
        );
      return h('div', { class: 'segments whole', role: 'group', 'aria-label': 'Порядок строк' }, option('По порядку значков', false), option('С чего начать', true));
    }

    function details(item: StoredPick, index: number): HTMLElement {
      const spares = item.candidates.filter(({ markerNumber }) => markerNumber !== item.markerNumber).slice(0, SPARES);
      return h(
        'div',
        { class: 'spares' },
        spares.length > 0 && h('h3', null, 'Можно взять вместо него'),
        // Запасные идут по общей оценке, поэтому проценты могут стоять не по порядку.
        spares.some(({ deltaE }, i) => i > 0 && gradeOf(deltaE).percent > gradeOf(spares[i - 1].deltaE).percent) &&
          h('p', { class: 'hint' }, 'Сверху те, что лучше сочетаются с близкими оттенками.'),
        spares.map(({ markerNumber, deltaE }) => {
          const taken = owner.get(markerNumber);
          return h(
            'button',
            { type: 'button', class: 'spare', on: { click: () => void pick(index, markerNumber) } },
            h(
              'span',
              { class: 'swatch pair' },
              h('span', { style: { background: css(legend[index].rgb) } }),
              h('span', { style: { background: css(palette[markerNumber] ?? [255, 255, 255]) } }),
            ),
            h('span', { class: 'number' }, markerNumber, taken !== undefined && h('span', { class: 'hint' }, `уже занят значком ${legend[taken].symbol}`)),
            score(deltaE),
          );
        }),
        item.locked &&
          h(
            'button',
            {
              type: 'button',
              class: 'link',
              on: {
                click: () =>
                  void change(() => release(code, markers, index), (before, after) => describe(before, after, index)),
              },
            },
            'Это ваш выбор. Вернуть подобранный маркер',
          ),
        item.related.length > 0 &&
          h(
            'p',
            { class: 'family' },
            h('span', { class: 'hint' }, item.related.length > 1 ? 'Близкий оттенок у значков' : 'Близкий оттенок у значка'),
            item.related.map((i) =>
              h('span', { class: 'relative' }, h('span', { style: { background: colorOf(code, picks[i].markerNumber) } }), legend[i].symbol),
            ),
          ),
      );
    }
  }
  /** Умный вместо обычного или наоборот. */
  const swap = (): Promise<void> =>
    inTurn(async () => {
      const before = code;
      code = swapSmart(code);
      changed = changes(before, code);
      render();
      await options.save(code).catch((error: unknown) => oops('Не получилось записать изменение.', error));
    });
  const dropReference = async (): Promise<void> => {
    const { reference: _, ...rest } = code;
    job?.stop();
    code = rest;
    try {
      await options.save(code);
      await refresh();
    } catch (error) {
      oops('Не получилось записать изменение.', error);
    }
  };

  // Кнопка умного подбора появляется и пропадает вместе со связью.
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  const running = findJob(options.jobId);
  if (running) follow(running);
  else if (options.wantSmart && code.reference && markers.length && !smartObstacle()) {
    runSmart();
    // Отметка «запустить самим» больше не нужна: иначе при каждом открытии экрана ушёл бы новый запрос.
    void options.save(code).catch((error: unknown) => console.warn('Подбор не записан', error));
  }
  render();

  const more = (): Promise<void> =>
    menu(options.title, [
      { label: 'Подобрать заново', hint: 'По нынешнему набору. Маркеры, которые вы выбрали сами, останутся', run: () => void again() },
      ...MODES.map(({ mode, label, hint }) => ({ label, hint, current: mode === code.mode, run: () => void again(mode) })),
      ...(code.reference
        ? [
            ...(code.smart && hasKey() ? [{ label: 'Умный подбор заново', hint: 'Claude ещё раз посмотрит на картинку. Это новый платный запрос', run: runSmart }] : []),
            { label: 'Заменить цветной образец', run: () => go(`/match/reference/${options.id}`) },
            { label: 'Убрать цветной образец', hint: 'Маркеры останутся, картинки с превью не будет', run: () => void dropReference() },
          ]
        : []),
      ...(options.menu ?? []),
    ]);

  return {
    title: options.title,
    tab: options.tab,
    back: options.back,
    focused: options.tab === 'match',
    actions: h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Ещё', on: { click: () => void more() } }, icon('more')),
    body,
    footer: options.footer && h('div', { class: 'stack' }, options.footer(settled)),
    dispose: () => {
      alive = false;
      window.removeEventListener('online', render);
      window.removeEventListener('offline', render);
    },
  };
}

/**
 * Порядок закрашивания (ТЗ FR-33): от самого светлого маркера к самому тёмному, белый первым.
 * Светлоту берём у маркера, а не у цвета страницы. Один маркер на несколько значков — один шаг.
 */
export function lightFirst({ picks, palette }: PageCode): { index: number; step: number | null }[] {
  const lightness = (number: number | null): number => {
    const rgb = number === null ? undefined : palette[number];
    return rgb ? srgbToLab(rgb)[0] : -1;
  };
  const steps = new Map<number, number>();
  return picks
    .map(({ markerNumber }, index) => ({ index, markerNumber, light: lightness(markerNumber) }))
    .sort((a, b) => b.light - a.light || (a.markerNumber ?? 0) - (b.markerNumber ?? 0) || a.index - b.index)
    .map(({ index, markerNumber }) => {
      if (markerNumber !== null && !steps.has(markerNumber)) steps.set(markerNumber, steps.size + 1);
      return { index, step: markerNumber === null ? null : (steps.get(markerNumber) ?? null) };
    });
}

const colorOf = (code: PageCode, number: number | null): string => {
  const rgb = number === null ? undefined : code.palette[number];
  return rgb ? css(rgb) : 'transparent';
};

function score(deltaE: number): HTMLElement {
  const { percent, grade, word } = gradeOf(deltaE);
  return h('span', { class: `score ${grade}` }, h('strong', null, `${percent} %`), h('span', null, word));
}

/** Короткое замечание под строкой. О далёком цвете уже сказано словами рядом с процентом. */
function remark(pick: StoredPick, symbolsOf: (indexes: number[]) => string, smart: boolean, previous?: number | null): Child {
  const notes: string[] = [];
  if (previous) notes.push(`раньше ${previous}`);
  if (pick.similar.length) notes.push(`почти как у ${pick.similar.length > 1 ? 'значков' : 'значка'} ${symbolsOf(pick.similar)}`);
  // Умный подбор видел картинку целиком: спорить с ним по двум соседним оттенкам незачем.
  if (!smart && pick.warnings.includes('breaks-harmony') && pick.related.length) {
    notes.push(`рядом с ${symbolsOf(pick.related)} может выбиваться`);
  }
  return notes.length > 0 && h('p', { class: 'remark' }, notes.join(' · '));
}

/** Чем отличаются выборы: порядковый номер значка → прежний маркер. */
const changes = (before: PageCode, after: PageCode): Map<number, number | null> =>
  new Map(
    after.picks.flatMap(({ markerNumber }, i) => {
      const previous = before.picks[i].markerNumber;
      return markerNumber === previous ? [] : [[i, previous] as const];
    }),
  );

/** «Значок 4: маркер 215. Вместе с ним изменились значки 6 и 7.» */
function describe(before: PageCode, after: PageCode, index: number): string {
  const others = [...changes(before, after).keys()].filter((i) => i !== index).map((i) => after.legend[i].symbol);
  const main = `Значок ${after.legend[index].symbol}: маркер ${after.picks[index].markerNumber ?? 'не нашёлся'}.`;
  if (!others.length) return main;
  if (others.length > 6) return `${main} Вместе с ним изменилось ещё ${plural(others.length, 'значок', 'значка', 'значков')}.`;
  return `${main} Вместе с ним ${others.length > 1 ? 'изменились значки' : 'изменился значок'} ${listed(others)}.`;
}
