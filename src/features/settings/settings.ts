/** Настройки: ключ, модель, расход, резервная копия, справка. */
import { AiError, checkKey, DEFAULT_MODEL } from '../../ai/index.ts';
import { isDemo } from '../../app/demo.ts';
import { refresh } from '../../app/router.ts';
import type { Screen } from '../../app/router.ts';
import { appVersion } from '../../app/update.ts';
import { BackupError, isSetOnly, libraryLoss, makeBackup, parseBackup, restoreBackup } from '../../storage/backup.ts';
import type { Backup } from '../../storage/backup.ts';
import { loadSet } from '../../storage/db.ts';
import { loadKey, loadSettings, saveKey, saveSettings } from '../../storage/settings.ts';
import type { Settings } from '../../storage/settings.ts';
import { fill, h } from '../../ui/dom.ts';
import type { Child } from '../../ui/dom.ts';
import { guideLink } from '../../ui/guide-link.ts';
import { ask, busy, oops, toast } from '../../ui/sheet.ts';
import { plural, SMART_COST, when } from '../../ui/words.ts';

const MODELS: { id: string; label: string }[] = [
  { id: DEFAULT_MODEL, label: 'Opus 5.6 — обычный выбор' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6 — вдвое дешевле' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2 — вдвое дороже, для трудных фото' },
];

export function settingsScreen(): Screen {
  return { title: 'Настройки', tab: 'settings', body: [guideLink(), keySection(), dataSection(), helpSection()] };
}

/* ---------- Ключ и модель ---------- */

function keySection(): HTMLElement {
  const settings = loadSettings();
  const status = h('p', { class: 'hint', role: 'status' });
  const input = h('input', {
    type: 'password',
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    placeholder: 'sk-ant-…',
    value: loadKey(),
  });
  const say = (text: string, problem = false): void => {
    status.className = problem ? 'problem' : 'hint';
    status.textContent = text;
  };
  const store = (): string => {
    const key = input.value.trim();
    saveKey(key);
    return key;
  };
  input.addEventListener('change', () => say(store() ? 'Ключ записан на этом устройстве.' : 'Ключ удалён. Полоску и карточки можно размечать вручную.'));

  const verify = async (): Promise<void> => {
    if (isDemo) return say('Сейчас демонстрация, ключ в ней не нужен.');
    const apiKey = store();
    if (!apiKey) {
      say('Сначала вставьте ключ.', true);
      input.focus();
      return;
    }
    try {
      await busy('Проверяю ключ…', () => checkKey({ apiKey, model: loadSettings().model }));
      say('Ключ работает.');
    } catch (error) {
      say(error instanceof AiError ? error.message : 'Не получилось проверить ключ. Попробуйте позже.', true);
    }
  };

  const known = MODELS.some(({ id }) => id === settings.model);
  const model: HTMLSelectElement = h(
    'select',
    { on: { change: () => saveSettings({ model: model.value }) } },
    MODELS.map(({ id, label }) => h('option', { value: id, selected: id === settings.model }, label)),
    !known && h('option', { value: settings.model, selected: true }, settings.model),
  );

  return h(
    'section',
    { class: 'block' },
    h('h2', null, 'Автоматический поиск'),
    h('p', { class: 'hint' }, 'С ключом Claude API приложение само находит полоску с цветами, читает номера на карточках и подбирает маркеры по цветному образцу. Без ключа полоску и карточки можно показать вручную, а подбор будет обычным.'),
    h('label', { class: 'field' }, h('span', null, 'Ключ Claude API'), input),
    status,
    h('button', { class: 'button', type: 'button', on: { click: () => void verify() } }, 'Проверить ключ'),
    h('label', { class: 'field' }, h('span', null, 'Модель'), model),
    smartSwitch(settings.smartAtOnce === true),
    settings.lastUsage && usageLine(settings.lastUsage),
    settings.smartUsage && smartLine(settings.smartUsage),
  );
}

function smartSwitch(on: boolean): HTMLElement {
  const box: HTMLInputElement = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: on,
    'aria-describedby': 'smart-cost',
    on: { change: () => saveSettings({ smartAtOnce: box.checked }) },
  });
  return h(
    'div',
    null,
    h('label', { class: 'choice' }, box, h('span', null, 'Запускать умный подбор сразу')),
    h('p', { class: 'hint', id: 'smart-cost' }, `Это ${SMART_COST} на страницу с обычной моделью. Если выключено, подбор запускается кнопкой на готовом коде.`),
  );
}

const RECOGNIZED = { legend: 'Полоска', card: 'Карточка', reference: 'Цветной образец' };

function priceOf(usd: number | null): string {
  if (usd === null) return 'стоимость неизвестна';
  const cents = usd * 100;
  return cents < 0.1 ? 'меньше 0,1 цента' : `около ${cents.toFixed(1).replace('.', ',')} цента`;
}

function smartLine({ at, usage, failed, count, totalUsd }: NonNullable<Settings['smartUsage']>): HTMLElement {
  return h(
    'p',
    { class: 'usage' },
    h('strong', null, `Последний умный подбор: ${priceOf(usage.costUsd)}`),
    h('span', { class: 'hint' }, `${when(at)}${failed ? ', без результата' : ''}. Всего на этом устройстве: ${plural(count, 'раз', 'раза', 'раз')}, ${priceOf(totalUsd)}. ${usage.model}`),
  );
}

function usageLine({ what, at, usage, failed }: NonNullable<Settings['lastUsage']>): HTMLElement {
  const price = priceOf(usage.costUsd);
  const thousands = (n: number): string => n.toLocaleString('ru');
  return h(
    'p',
    { class: 'usage' },
    h('strong', null, `Последнее распознавание: ${price}`),
    h(
      'span',
      { class: 'hint' },
      `${RECOGNIZED[what]}, ${when(at)}${failed ? ', без результата' : ''}. ${plural(usage.requests, 'запрос', 'запроса', 'запросов')}, токенов: ${thousands(usage.inputTokens)} на вход, ${thousands(usage.outputTokens)} на выход. ${usage.model}`,
    ),
  );
}

/* ---------- Резервная копия ---------- */

function dataSection(): HTMLElement {
  const file = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'visually-hidden',
    tabindex: '-1',
    'aria-hidden': 'true',
    'data-backup': true,
    on: {
      change: () => {
        const chosen = file.files?.[0];
        file.value = '';
        if (chosen) void importFile(chosen);
      },
    },
  });
  return h(
    'section',
    { class: 'block' },
    h('h2', null, 'Копия данных'),
    h('p', { class: 'hint' }, 'Набор и библиотека хранятся только на этом устройстве. Сохраните копию, чтобы не потерять их или перенести на другой телефон. Ключ в копию не попадает.'),
    h('button', { class: 'button', type: 'button', on: { click: () => void exportFile('all') } }, 'Сохранить копию'),
    h('button', { class: 'button', type: 'button', on: { click: () => file.click() } }, 'Загрузить из копии'),
    h('button', { class: 'link', type: 'button', on: { click: () => void exportFile('set') } }, 'Сохранить только набор маркеров'),
    h('p', { class: 'hint' }, 'Файл, где только набор, при загрузке меняет одни маркеры. Книги и страницы остаются.'),
    file,
  );
}

async function exportFile(part: 'all' | 'set'): Promise<void> {
  try {
    const backup = await makeBackup(part);
    const name = part === 'all' ? `markers-${backup.exportedAt.slice(0, 10)}.json` : 'marker-set.json';
    const file = new File([JSON.stringify(backup)], name, { type: 'application/json' });
    // На iPhone скачивание из приложения на домашнем экране ненадёжно, там удобнее «Поделиться».
    const apple = 'standalone' in navigator;
    if (apple && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    const url = URL.createObjectURL(file);
    h('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(`Файл ${name} сохранён в загрузки`);
  } catch (error) {
    // Человек закрыл окно «Поделиться».
    if (error instanceof DOMException && error.name === 'AbortError') return;
    oops('Не получилось сохранить копию.', error);
  }
}

async function importFile(file: File): Promise<void> {
  let backup: Backup;
  try {
    backup = parseBackup(await file.text());
  } catch (error) {
    oops(error instanceof BackupError ? error.message : 'Не получилось прочитать файл.', error);
    return;
  }
  const setOnly = isSetOnly(backup);
  const yes = await ask({
    title: setOnly ? 'Заменить набор маркеров?' : 'Заменить все данные?',
    text: setOnly ? await aboutSet(backup) : await aboutEverything(backup),
    yes: setOnly ? 'Заменить набор' : 'Заменить всё',
    danger: true,
  });
  if (!yes) return;
  try {
    await restoreBackup(backup);
    toast(setOnly ? 'Набор загружен' : 'Данные загружены');
    await refresh();
  } catch (error) {
    oops('Не получилось записать данные.', error);
  }
}

async function aboutSet(backup: Backup): Promise<Child> {
  const now = (await loadSet()).markers.length;
  return [
    h('p', null, `Файл сохранён ${when(backup.exportedAt)}, в нём ${plural(backup.set.markers.length, 'маркер', 'маркера', 'маркеров')}.${now ? ` Они встанут вместо нынешних, сейчас их ${now}.` : ''}`),
    h('p', null, 'Книги и сохранённые страницы останутся как есть.'),
  ];
}

/** Полная копия заменяет и библиотеку, поэтому сначала говорим, сколько страниц пропадёт. */
async function aboutEverything(backup: Backup): Promise<Child> {
  const { set, books, pages } = backup;
  const { lost, reverted } = await libraryLoss(backup);
  return [
    lost > 0 && h('p', { class: 'note' }, h('strong', null, `Из библиотеки ${lost % 10 === 1 && lost % 100 !== 11 ? 'пропадёт' : 'пропадут'} ${plural(lost, 'страница', 'страницы', 'страниц')}.`), ' В файле их нет, вернуть их будет нельзя.'),
    reverted > 0 && h('p', { class: 'note' }, `На ${plural(reverted, 'странице', 'страницах', 'страницах')} пропадут правки, сделанные после этой копии.`),
    h(
      'p',
      null,
      `Файл сохранён ${when(backup.exportedAt)}, в нём ${plural(set.markers.length, 'маркер', 'маркера', 'маркеров')}, ${plural(books.length, 'книга', 'книги', 'книг')}, ${plural(pages.length, 'страница', 'страницы', 'страниц')}. Набор и библиотека в приложении заменятся данными из файла. Начатый, но не сохранённый подбор страницы тоже пропадёт.`,
    ),
  ];
}

/* ---------- Справка ---------- */

function helpSection(): HTMLElement {
  const version = h('p', { class: 'hint' });
  fill(version, `Версия: ${appVersion}`);
  return h(
    'section',
    { class: 'block help' },
    h('h2', null, 'Что куда отправляется'),
    h(
      'ul',
      null,
      h('li', null, 'Фото уходит только в Claude API и только если введён ключ: чтобы найти полоску или цветной образец и прочитать номера. Для умного подбора туда же уходит картинка образца. Цвета приложение измеряет само, на телефоне.'),
      h('li', null, 'Без ключа фото никуда не отправляется, и приложение работает без интернета.'),
      h('li', null, 'Набор, библиотека и ключ хранятся только на этом устройстве.'),
    ),
    version,
  );
}
