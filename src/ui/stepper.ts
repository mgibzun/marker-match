/** Число с кнопками «меньше» и «больше». */
import { h } from './dom.ts';
import { icon } from './icons.ts';

export interface StepperOptions {
  value: number;
  min: number;
  max: number;
  label: string;
  onChange: (value: number) => void;
}

export function stepper({ value, min, max, label, onChange }: StepperOptions): HTMLElement {
  let current = value;
  const output = h('output', { 'aria-live': 'polite' }, current);
  const change = (step: number): void => {
    const next = Math.min(max, Math.max(min, current + step));
    if (next === current) return;
    current = next;
    output.textContent = String(current);
    onChange(current);
  };
  return h(
    'div',
    { class: 'stepper', role: 'group', 'aria-label': label },
    h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Меньше', on: { click: () => change(-1) } }, icon('minus')),
    output,
    h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Больше', on: { click: () => change(1) } }, icon('plus')),
  );
}
