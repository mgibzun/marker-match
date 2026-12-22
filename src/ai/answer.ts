/**
 * Проверка разобранного JSON. Схема в запросе не отменяет её: сервер не проверяет
 * диапазоны и длины, а новые модели могут прислать ответ, не попавший в схему.
 */
import type { Point } from '../core/types.ts';
import type { Size } from './image.ts';

/** Ответ модели не прошёл проверку. Наружу не выходит: превращается в AiError вида bad-output. */
export class InvalidAnswer extends Error {}

export type Fields = Record<string, unknown>;

export function asObject(value: unknown, name: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidAnswer(`${name}: не объект`);
  return value as Fields;
}

export function asArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new InvalidAnswer(`${name}: не список`);
  return value;
}

export function asNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new InvalidAnswer(`${name}: не число`);
  return value;
}

/** Целое число из диапазона, включая границы. */
export function asInteger(value: unknown, name: string, min: number, max: number): number {
  const number = asNumber(value, name);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new InvalidAnswer(`${name}: ${number} не целое от ${min} до ${max}`);
  }
  return number;
}

export function asString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new InvalidAnswer(`${name}: не строка`);
  return value.trim();
}

export function asBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new InvalidAnswer(`${name}: не логическое значение`);
  return value;
}

/** Точка на изображении. Чуть вышедшую за край возвращаем на край, как советует документация. */
export function asPoint(value: unknown, name: string, { width, height }: Size): Point {
  const fields = asObject(value, name);
  const clamp = (v: number, max: number): number => Math.min(Math.max(v, 0), max);
  return {
    x: clamp(asNumber(fields.x, `${name}.x`), width),
    y: clamp(asNumber(fields.y, `${name}.y`), height),
  };
}

/* ---------- Заготовки JSON Schema ---------- */

/** Все поля обязательны, лишние запрещены — иначе API схему не примет или пропустит поле. */
export function objectSchema(properties: Record<string, object>): object {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}
export const listSchema = (items: object): object => ({ type: 'array', items });
export const POINT_SCHEMA = objectSchema({ x: { type: 'number' }, y: { type: 'number' } });
