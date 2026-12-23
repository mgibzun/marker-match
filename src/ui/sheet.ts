/** Всплывающие панели, вопросы, короткие сообщения и индикатор ожидания. */
import { fill, h, painted } from './dom.ts';
import type { Child } from './dom.ts';
import { icon } from './icons.ts';

/** Открытые панели и действие, которое закрывает каждую. */
const openSheets = new Map<HTMLDialogElement, () => void>();

/** Закрыть всё открытое: вызывается при переходе на другой экран. */
export function closeSheets(): void {
  for (const close of [...openSheets.values()]) close();
}
export const hasSheets = (): boolean => openSheets.size > 0;

export interface SheetOptions {
  title: string;
  /** 'top' — панель прижата к верху, чтобы её не закрыла клавиатура. */
  place?: 'bottom' | 'top';
}

/** Показать панель и дождаться ответа. undefined — закрыли без выбора. */
export function sheet<T>(options: SheetOptions, build: (close: (value?: T) => void) => Child): Promise<T | undefined> {
  return new Promise((resolve) => {
    // Ответ отдаём сразу: событие close браузер может прислать с заметной задержкой.
    const close = (value?: T): void => {
      if (!openSheets.delete(dialog)) return;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    const title = h('h2', { id: `sheet-${Date.now()}` }, options.title);
    const dialog = h(
      'dialog',
      { class: options.place === 'top' ? 'sheet sheet-top' : 'sheet', 'aria-labelledby': title.id },
      h(
        'div',
        { class: 'sheet-body' },
        h(
          'div',
          { class: 'sheet-head' },
          title,
          h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Закрыть', on: { click: () => close() } }, icon('close')),
        ),
        build(close),
      ),
    );
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) close();
    });
    // Закрыли клавишей Esc или жестом «назад».
    dialog.addEventListener('close', () => close());
    // Без поля ввода внимание — на заголовке, а не на крестике.
    if (!dialog.querySelector('[autofocus]')) {
      title.tabIndex = -1;
      title.autofocus = true;
    }
    openSheets.set(dialog, close);
    document.body.append(dialog);
    dialog.showModal();
  });
}

export interface Question {
  title: string;
  text?: Child;
  yes: string;
  no?: string;
  danger?: boolean;
}

export async function ask(question: Question): Promise<boolean> {
  const answer = await sheet<boolean>({ title: question.title }, (close) => [
    typeof question.text === 'string' ? h('p', null, question.text) : question.text,
    h(
      'div',
      { class: 'stack' },
      h(
        'button',
        { class: question.danger ? 'button danger' : 'button primary', type: 'button', on: { click: () => close(true) } },
        question.yes,
      ),
      h('button', { class: 'button', type: 'button', on: { click: () => close(false) } }, question.no ?? 'Отмена'),
    ),
  ]);
  return answer === true;
}

export interface MenuItem {
  label: string;
  hint?: string;
  current?: boolean;
  danger?: boolean;
  run: () => void;
}

export async function menu(title: string, items: MenuItem[]): Promise<void> {
  const chosen = await sheet<MenuItem>({ title }, (close) =>
    h(
      'div',
      { class: 'menu' },
      items.map((item) =>
        h(
          'button',
          {
            class: item.danger ? 'menu-item danger-text' : 'menu-item',
            type: 'button',
            'aria-current': item.current ? 'true' : null,
            on: { click: () => close(item) },
          },
          h('span', { class: 'grow' }, h('span', { class: 'menu-label' }, item.label), item.hint && h('span', { class: 'hint' }, item.hint)),
          item.current && icon('check'),
        ),
      ),
    ),
  );
  chosen?.run();
}

/* ---------- Короткие сообщения ---------- */

let toastTimer = 0;

export function toast(text: string, action?: { label: string; run: () => void; keep?: boolean }): void {
  const host = document.getElementById('toasts');
  if (!host) return;
  clearTimeout(toastTimer);
  const hide = (): void => fill(host);
  fill(
    host,
    h(
      'div',
      { class: 'toast' },
      h('span', { class: 'grow' }, text),
      action &&
        h(
          'button',
          {
            type: 'button',
            on: {
              click: () => {
                hide();
                action.run();
              },
            },
          },
          action.label,
        ),
    ),
  );
  if (!action?.keep) toastTimer = window.setTimeout(hide, action ? 7000 : 4000);
}

/* ---------- Ожидание ---------- */

/** Показывает индикатор, пока идёт работа. Кнопка отмены появляется, если задано cancel. */
export async function busy<T>(text: string, task: () => Promise<T>, cancel?: { label: string; run: () => void }): Promise<T> {
  const dialog = h(
    'dialog',
    { class: 'busy', 'aria-label': text },
    h('div', { class: 'spinner', 'aria-hidden': 'true' }),
    h('p', { role: 'status' }, text),
    cancel && h('button', { class: 'button', type: 'button', on: { click: cancel.run } }, cancel.label),
  );
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancel?.run();
  });
  document.body.append(dialog);
  dialog.showModal();
  try {
    await painted();
    return await task();
  } finally {
    dialog.close();
    dialog.remove();
  }
}

/** Ошибку, которую мы не ждали, показываем коротко, подробности — в консоль. */
export function oops(text: string, error: unknown): void {
  console.error(text, error);
  toast(text);
}
