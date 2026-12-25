/** Поправка светлоты снимка: один и тот же цвет на разных снимках должен давать одно число. */
import { clamp } from './stats.ts';
import type { Lab, Tone } from './types.ts';

export type { Tone } from './types.ts';

/** Исправить светлоту. Оттенок и насыщенность обработка снимка почти не меняет. */
export function applyTone({ knots }: Tone, [l, a, b]: Lab): Lab {
  if (l <= knots[0][0]) return [clamp(l + knots[0][1], 0, 100), a, b];
  const k = Math.max(1, knots.findIndex(([level]) => l <= level));
  const [[from, low], [to, high]] = [knots[k - 1], knots[k]];
  return [clamp(l + low + ((l - from) / (to - from)) * (high - low), 0, 100), a, b];
}
