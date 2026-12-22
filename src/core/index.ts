/**
 * Заглушки ядра. Сессия A заменяет их настоящей реализацией, сохраняя имена и сигнатуры из CoreApi.
 * Заглушки нужны, чтобы интерфейс и модуль распознавания собирались до готовности ядра.
 *
 * Правила для всего кода в src/core и src/ai: импорты с расширением .ts, только стираемый
 * синтаксис TypeScript (без enum, namespace и свойств-параметров конструктора).
 * Тогда код запускается в Node 24 без сборки и без установленных пакетов.
 */
import type { CoreApi } from './types.ts';

export type * from './types.ts';

function todo(name: string): never {
  throw new Error(`core.${name}: ещё не реализовано`);
}

export const srgbToLab: CoreApi['srgbToLab'] = () => todo('srgbToLab');
export const labToSrgb: CoreApi['labToSrgb'] = () => todo('labToSrgb');
export const deltaE2000: CoreApi['deltaE2000'] = () => todo('deltaE2000');
export const matchPercent: CoreApi['matchPercent'] = () => todo('matchPercent');
export const defaultSymbols: CoreApi['defaultSymbols'] = () => todo('defaultSymbols');
export const measureCard: CoreApi['measureCard'] = () => todo('measureCard');
export const refineCardGrid: CoreApi['refineCardGrid'] = () => todo('refineCardGrid');
export const measurePoint: CoreApi['measurePoint'] = () => todo('measurePoint');
export const detectLegend: CoreApi['detectLegend'] = () => todo('detectLegend');
export const matchLegend: CoreApi['matchLegend'] = () => todo('matchLegend');
