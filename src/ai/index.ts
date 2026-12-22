/**
 * Распознавание через Claude API (ТЗ 5.6, 8.1). Публичный интерфейс — AiApi из types.ts.
 * Модуль даёт только геометрию и текст: цвет измеряет ядро по пикселям фото.
 * Не использует DOM: одинаково работает в браузере и в Node.
 */
import { readCard } from './card.ts';
import { findLegend } from './legend.ts';
import { modelOf, operate } from './session.ts';
import { createTransport } from './transport.ts';
import type { AiApi } from './types.ts';

export * from './types.ts';

export const recognizeLegend: AiApi['recognizeLegend'] = async (image, context) =>
  operate(context, (session) => findLegend(session, image));

export const recognizeCard: AiApi['recognizeCard'] = async (image, context) =>
  operate(context, (session) => readCard(session, image));

/** Запрос сведений о модели: проверяет ключ и доступ к модели, токенов не тратит. */
export const checkKey: AiApi['checkKey'] = async (settings, signal) =>
  createTransport(settings.apiKey).retrieveModel(modelOf(settings), { signal });
