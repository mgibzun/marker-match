/**
 * Распознавание через Claude API (ТЗ 5.6, 8.1). Публичный интерфейс — AiApi из types.ts.
 * Модуль даёт только геометрию и текст: цвет измеряет ядро по пикселям фото.
 * Не использует DOM: одинаково работает в браузере и в Node.
 */
import * as candidates from './candidates.ts';
import { readCard } from './card.ts';
import { findLegend } from './legend.ts';
import { findReference } from './reference.ts';
import { modelOf, operate } from './session.ts';
import { matchSmart } from './smart.ts';
import { createTransport } from './transport.ts';
import type { AiApi } from './types.ts';

export * from './types.ts';

export const recognizeLegend: AiApi['recognizeLegend'] = async (image, context) =>
  operate(context, (session) => findLegend(session, image));

export const recognizeCard: AiApi['recognizeCard'] = async (image, context) =>
  operate(context, (session) => readCard(session, image));

export const recognizeReference: AiApi['recognizeReference'] = async (image, context) =>
  operate(context, (session) => findReference(session, image));

export const chooseMarkers: AiApi['chooseMarkers'] = async (request, context) =>
  operate(context, (session) => matchSmart(session, request));

export const smartCandidates: AiApi['smartCandidates'] = candidates.smartCandidates;

/** Запрос сведений о модели: проверяет ключ и доступ к модели, токенов не тратит. */
export const checkKey: AiApi['checkKey'] = async (settings, signal) =>
  createTransport(settings.apiKey).retrieveModel(modelOf(settings), { signal });
