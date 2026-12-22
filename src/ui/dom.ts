/** Мелкие помощники для DOM. Текст всегда вставляется как текст, HTML из строк не разбирается. */

export type Child = Node | string | number | null | undefined | false | Child[];

export interface Props {
  class?: string;
  style?: Record<string, string>;
  on?: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void };
  [attribute: string]: unknown;
}

/** Создать элемент: h('button', { class: 'x', on: { click } }, 'Текст'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'on') {
      for (const [type, handler] of Object.entries(value as object)) el.addEventListener(type, handler as EventListener);
    } else if (name === 'style') {
      for (const [key, item] of Object.entries(value as Record<string, string>)) el.style.setProperty(key, item);
    } else if (name === 'value') {
      (el as unknown as HTMLInputElement).value = String(value);
    } else {
      el.setAttribute(name, value === true ? '' : String(value));
    }
  }
  append(el, children);
  return el;
}

function append(parent: ParentNode, children: Child[]): void {
  for (const child of children) {
    if (Array.isArray(child)) append(parent, child);
    else if (child !== null && child !== undefined && child !== false) parent.append(child instanceof Node ? child : String(child));
  }
}

export function fill(parent: ParentNode, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, children);
}

/** Дождаться, пока браузер покажет уже сделанные изменения. Если кадров нет (окно закрыто другим), долго не ждём. */
export function painted(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 120);
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}
