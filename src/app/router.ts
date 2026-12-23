/** Переходы между экранами: адрес после #, чтобы сайт работал из любой папки и кнопка «назад» тоже. */
import { h, fill } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import type { IconName } from '../ui/icons.ts';
import { closeSheets } from '../ui/sheet.ts';
import { isDemo } from './demo.ts';

export type Tab = 'match' | 'library' | 'markers' | 'settings';

export interface Screen {
  title: string;
  tab: Tab;
  body: Child;
  /** Закреплённые внизу кнопки. */
  footer?: Child;
  /** Кнопки справа в шапке. */
  actions?: Child;
  /** Куда ведёт стрелка «назад». Нет — это корневой экран вкладки. */
  back?: string;
  /** Экран одного шага: нижняя панель спрятана, чтобы осталось больше места. */
  focused?: boolean;
  /** Освободить ресурсы при уходе с экрана. */
  dispose?: () => void;
}

/** Строка — переадресация на другой адрес. */
export type Route = (params: string[]) => Screen | string | Promise<Screen | string>;

const TABS: { tab: Tab; label: string; icon: IconName }[] = [
  { tab: 'match', label: 'Подбор', icon: 'match' },
  { tab: 'library', label: 'Библиотека', icon: 'book' },
  { tab: 'markers', label: 'Набор', icon: 'markers' },
  { tab: 'settings', label: 'Настройки', icon: 'settings' },
];

let routes: [RegExp, Route][] = [];
let current: Screen | null = null;
/** Адреса, по которым можно вернуться внутри приложения. */
const trail: string[] = [];
let replacing = false;
let ticket = 0;

const path = (): string => location.hash.slice(1) || '/match';

export function go(to: string, options?: { replace?: boolean }): void {
  if (to === path()) {
    void show();
    return;
  }
  if (options?.replace) {
    replacing = true;
    location.replace(`#${to}`);
  } else {
    location.hash = to;
  }
}

/** Назад: по истории, если пришли оттуда, иначе прямо на родительский экран. */
export function goBack(parent: string): void {
  if (trail[trail.length - 2] === parent) history.back();
  else go(parent, { replace: true });
}

/** Экран, с которого пришли на текущий: для экранов, куда ведут несколько дорог. */
export const cameFrom = (): string => trail[trail.length - 2] ?? '';

/** Перерисовать текущий экран: данные изменились. */
export const refresh = (): Promise<void> => show(true);

/** Открыт корневой экран вкладки, ничего не делается. */
export const isIdle = (): boolean => current !== null && !current.back;

export function startRouter(table: Record<string, Route>): void {
  routes = Object.entries(table).map(([pattern, route]) => [
    new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`),
    route,
  ]);
  window.addEventListener('hashchange', () => {
    remember();
    void show();
  });
  remember();
  void show();
}

function remember(): void {
  const here = path();
  if (replacing) trail[Math.max(0, trail.length - 1)] = here;
  else if (trail[trail.length - 2] === here) trail.pop();
  else trail.push(here);
  replacing = false;
}

async function show(keepScroll = false): Promise<void> {
  const mine = ++ticket;
  const here = path();
  closeSheets();
  let screen: Screen | string = '/match';
  for (const [pattern, route] of routes) {
    const found = pattern.exec(here);
    if (!found) continue;
    try {
      screen = await route(found.slice(1).map(decodeURIComponent));
    } catch (error) {
      console.error(error);
      screen = failure(error);
    }
    break;
  }
  // Пока экран готовился, ушли на другой.
  if (mine !== ticket) {
    if (typeof screen !== 'string') screen.dispose?.();
    return;
  }
  if (typeof screen === 'string') {
    go(screen, { replace: true });
    return;
  }
  render(screen, keepScroll);
}

function render(screen: Screen, keepScroll: boolean): void {
  const root = document.getElementById('root');
  if (!root) return;
  const scroll = keepScroll ? (root.querySelector('main')?.scrollTop ?? 0) : 0;
  current?.dispose?.();
  current = screen;
  document.title = `${screen.title} — Подбор маркеров`;
  const heading = h('h1', { tabindex: '-1' }, screen.title);
  const main = h('main', null, screen.body);
  fill(
    root,
    h(
      'header',
      { class: 'top' },
      screen.back &&
        h(
          'button',
          { class: 'icon-button', type: 'button', 'aria-label': 'Назад', on: { click: () => goBack(screen.back ?? '/match') } },
          icon('back'),
        ),
      heading,
      isDemo && h('span', { class: 'badge' }, 'демо'),
      screen.actions,
    ),
    main,
    screen.footer && h('div', { class: 'footer' }, screen.footer),
    !screen.focused &&
      h(
        'nav',
        { class: 'tabs', 'aria-label': 'Разделы' },
        TABS.map(({ tab, label, icon: name }) =>
          h('a', { href: `#/${tab}`, 'aria-current': tab === screen.tab ? 'page' : null }, icon(name), h('span', null, label)),
        ),
      ),
  );
  main.scrollTop = scroll;
  // Для программ чтения с экрана: новый экран начинается с заголовка.
  if (!keepScroll && trail.length > 1) heading.focus({ preventScroll: true });
}

function failure(error: unknown): Screen {
  const text = error instanceof Error ? error.message : String(error);
  return {
    title: 'Что-то пошло не так',
    tab: 'match',
    body: [
      h('p', null, 'Экран не открылся. Попробуйте обновить страницу: сохранённые данные на месте.'),
      h('p', { class: 'hint' }, text),
      h('button', { class: 'button primary', type: 'button', on: { click: () => location.reload() } }, 'Обновить'),
    ],
  };
}
