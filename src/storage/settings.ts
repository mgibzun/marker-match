/**
 * Настройки и ключ. Лежат в localStorage этого устройства.
 * Ключ хранится отдельно, чтобы не попасть в экспорт или журнал вместе с остальным.
 */
import { DEFAULT_MODEL } from '../ai/index.ts';
import type { AiUsage } from '../ai/index.ts';

const KEY = 'marker-match:key';
const SETTINGS = 'marker-match:settings';

export interface Settings {
  model: string;
  /** failed — распознавание не удалось или его прервали, но часть запросов уже оплачена. */
  lastUsage?: { what: 'legend' | 'card' | 'reference'; at: string; usage: AiUsage; failed?: boolean };
  /** Запускать умный подбор сразу, без кнопки. По умолчанию нет: каждый запуск заметно стоит денег. */
  smartAtOnce?: boolean;
  /** Расход умного подбора: последний раз и всего на этом устройстве. */
  smartUsage?: { at: string; usage: AiUsage; failed?: boolean; count: number; totalUsd: number };
  /** Порядок строк готового кода: по значкам или от светлых маркеров к тёмным. */
  codeOrder?: 'symbols' | 'light';
  /** Книга, в которую сохраняли последней. */
  lastBookId?: string;
  /** Книга, страницу которой последней подбирали по номеру. */
  lastPalettesId?: string;
}

export function loadSettings(): Settings {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SETTINGS) ?? '{}');
    return { model: DEFAULT_MODEL, ...(saved as Partial<Settings>) };
  } catch {
    return { model: DEFAULT_MODEL };
  }
}

export function saveSettings(patch: Partial<Settings>): void {
  localStorage.setItem(SETTINGS, JSON.stringify({ ...loadSettings(), ...patch }));
}

export const loadKey = (): string => localStorage.getItem(KEY) ?? '';

export function saveKey(key: string): void {
  if (key) localStorage.setItem(KEY, key);
  else localStorage.removeItem(KEY);
}
