/**
 * Заглушки модуля распознавания. Сессия C заменяет их настоящей реализацией,
 * сохраняя имена и сигнатуры из AiApi.
 */
import { AiError, type AiApi } from './types.ts';

export * from './types.ts';

function todo(name: string): never {
  throw new AiError('other', `ai.${name}: ещё не реализовано`);
}

export const recognizeLegend: AiApi['recognizeLegend'] = async () => todo('recognizeLegend');
export const recognizeCard: AiApi['recognizeCard'] = async () => todo('recognizeCard');
export const checkKey: AiApi['checkKey'] = async () => todo('checkKey');
