/**
 * Кандидаты для умного подбора: ближайшие по ΔE и несколько маркеров того же характера —
 * чистых того же оттенка или нейтральных. Это страховка на случай неточно измеренного цвета:
 * когда оранжевый со снимка полоски вышел темнее картинки, ближе всего к нему оказались коричневые,
 * а чистые оранжевые начинались с 15-го места, и модель их не увидела бы.
 */
import { deltaE2000 } from '../core/index.ts';
import type { Lab } from '../core/types.ts';
import type { MarkerOption, SmartMatchCandidate } from './types.ts';

const NEAREST = 10;
const SAME_CHARACTER = 5;
/** Насыщенность C* цвета: ниже первой границы он выглядит серым, выше второй — цветным. */
const NEUTRAL = 12;
const COLOURFUL = 20;
const MAX_HUE_GAP = 20;
const MAX_LIGHTNESS_GAP = 25;

/** По возрастанию ΔE. current — маркер, выбранный сейчас: он в списке всегда, если есть в наборе. */
export function smartCandidates(target: Lab, markers: readonly MarkerOption[], current: number | null = null): SmartMatchCandidate[] {
  const all = markers
    .filter((marker) => marker.enabled)
    .map((marker) => ({ marker, deltaE: deltaE2000(target, marker.lab) }))
    .sort((a, b) => a.deltaE - b.deltaE);
  const chosen = new Set(all.slice(0, NEAREST));
  const similar = all.filter((option) => !chosen.has(option) && sameCharacter(target, option.marker.lab));
  for (const option of [...similar, ...all]) if (chosen.size < NEAREST + SAME_CHARACTER) chosen.add(option);
  return all
    .filter((option) => chosen.has(option) || option.marker.number === current)
    .map(({ marker, deltaE }) => ({ markerNumber: marker.number, name: marker.name ?? null, rgb: marker.rgb, deltaE }));
}

function sameCharacter(target: Lab, marker: Lab): boolean {
  if (Math.abs(target[0] - marker[0]) > MAX_LIGHTNESS_GAP) return false;
  const [wanted, has] = [chroma(target), chroma(marker)];
  if (wanted < NEUTRAL) return has < NEUTRAL * 0.75;
  if (wanted < COLOURFUL) return false;
  const gap = Math.abs(hue(target) - hue(marker));
  return has >= wanted * 0.85 && Math.min(gap, 360 - gap) <= MAX_HUE_GAP;
}

const chroma = ([, a, b]: Lab): number => Math.hypot(a, b);
const hue = ([, a, b]: Lab): number => (Math.atan2(b, a) * 180) / Math.PI;
