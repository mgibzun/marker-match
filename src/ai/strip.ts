/**
 * Полоска цветных квадратов со значками: общее для страницы (legend.ts) и цветного образца (reference.ts).
 *
 * Модель называет центры первого и последнего квадрата и размер квадрата. Рамку по ним строит код:
 * «верх» однозначно следует из направления чтения, поэтому его модель не определяет.
 * Если квадраты на фото мелкие, полоска вырезается, выпрямляется, увеличивается
 * и читается ещё раз: и значки, и границы на таком фрагменте точнее.
 */
import type { Point, Quad, RasterImage } from '../core/types.ts';
import { asArray, asBoolean, asNumber, asObject, asPoint, asString, InvalidAnswer, listSchema, objectSchema, POINT_SCHEMA } from './answer.ts';
import type { Fields } from './answer.ts';
import { distance, unitToQuad } from './geometry.ts';
import { cutOut, fitSize } from './image.ts';
import type { Size } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { AiError } from './types.ts';

/** Мельче этого шага (в отправленных пикселях) полоска перечитывается увеличенной. */
const READABLE_PITCH = 48;
/** Шаг квадратов на увеличенном фрагменте. */
const ZOOM_PITCH = 72;
/** Запас вокруг полоски на фрагменте. Вдоль — в шагах, поперёк — в размерах квадрата. */
const MARGIN_ALONG = 2;
const MARGIN_ALONG_WIDE = 6;
const MARGIN_ACROSS = 1.25;
/** Отношение шага к размеру квадрата. За пределами — модель ошиблась в счёте или в координатах. */
const MIN_ASPECT = 0.4;
const MAX_ASPECT = 3;

export interface Strip {
  /** Центры первого и последнего квадратов в порядке чтения. */
  first: Point;
  last: Point;
  /** Размер квадрата поперёк полоски. */
  size: number;
  symbols: string[];
  whole: boolean;
}

/* ---------- Вопрос и ответ ---------- */

export const STRIP_PROPERTIES = {
  first_square: POINT_SCHEMA,
  last_square: POINT_SCHEMA,
  square_size: { type: 'number' },
  symbols: listSchema({ type: 'string' }),
  fully_visible: { type: 'boolean' },
};

/** Описание полей для модели, кроме fully_visible. На английском: так вопросы вдвое короче в токенах. */
export const STRIP_FIELDS = `- first_square and last_square: the centres of the first and of the last square in reading order, as absolute pixel coordinates in this image (x grows to the right, y grows downwards). The first square is the one where the sequence begins, normally the symbol 1.
- square_size: the size of one square in pixels, measured across the strip.
- symbols: the symbols in reading order from first_square to last_square, exactly one entry per square, so the number of entries equals the number of squares. They are digits and lowercase Latin letters. The usual sequence is 1 2 3 4 5 6 7 8 9 0 a b c d e f g h j k m n p q r s t u v w x y z (without i, l, o) and it stops wherever the strip ends, but report what is actually printed, even where it differs. Write ? for a symbol that cannot be read.`;

export function readStrip(fields: Fields, size: Size): Strip {
  return {
    first: asPoint(fields.first_square, 'first_square', size),
    last: asPoint(fields.last_square, 'last_square', size),
    size: asNumber(fields.square_size, 'square_size'),
    symbols: asArray(fields.symbols, 'symbols').map((s) => asString(s, 'symbol')),
    whole: asBoolean(fields.fully_visible, 'fully_visible'),
  };
}

/** Пустая строка — полоска правдоподобна. */
export function stripProblem(strip: Strip): string {
  if (strip.symbols.length < 2) return 'в легенде меньше двух квадратов';
  if (strip.symbols.some((s) => s.length < 1 || s.length > 2)) return 'значок не из одного-двух символов';
  const aspect = pitch(strip) / strip.size;
  return aspect >= MIN_ASPECT && aspect <= MAX_ASPECT ? '' : 'число квадратов не вяжется с размером полоски';
}

/** Убирает негодное. Обрывок чужой легенды может не пройти проверку, это не повод отвергать целую. */
export function onlyGood<T>(found: T[], problemOf: (item: T) => string): T[] {
  const problems = found.map(problemOf);
  const good = found.filter((_, i) => !problems[i]);
  if (found.length && !good.length) throw new InvalidAnswer(problems[0]);
  return good;
}

/* ---------- Второй взгляд ---------- */

/**
 * Полоска, найденная на обзорном снимке, в координатах фото. Мелкая перечитывается увеличенной.
 * scale — во сколько раз фото больше отправленного снимка.
 */
export async function lookCloser(session: Session, photo: RasterImage, seen: Strip, scale: number): Promise<Strip> {
  if (Math.min(pitch(seen), seen.size) / scale >= READABLE_PITCH) return seen;
  const first = await readZoomed(session, photo, seen, MARGIN_ALONG);
  // Вверх ногами легко спутать 6 и 9, d и p, n и u, поэтому перевёрнутый фрагмент перечитываем.
  const reversed = dot(direction(first), direction(seen)) < 0;
  // Если полоска обрывается на краю самого фото, расширять фрагмент некуда.
  const cutOff = !first.whole && seen.whole;
  if (!reversed && !cutOff) return first;
  return readZoomed(session, photo, first, cutOff ? MARGIN_ALONG_WIDE : MARGIN_ALONG);
}

const ZOOM_SCHEMA = objectSchema({ strips: listSchema(objectSchema(STRIP_PROPERTIES)) });

const zoomPrompt = ({ width, height }: Size): string => `This image is ${width}x${height} pixels. It is an enlarged cut-out from a photo of a colouring book page, made around the page legend: a strip of coloured squares in one line, with one symbol printed inside each square. The strip is roughly horizontal. It normally reads from left to right, but it can also be upside down, and then the first square is on the right.

Report this strip. If a piece of another strip is also visible near an edge (the sequence starts again from 1), leave that piece out. Return an empty list if there is no strip. Give:
${STRIP_FIELDS}
- fully_visible: false if the strip continues beyond the edge of this image, otherwise true.`;

async function readZoomed(session: Session, photo: RasterImage, around: Strip, marginAlong: number): Promise<Strip> {
  const step = pitch(around);
  const region = stripFrame(around, marginAlong * step, MARGIN_ACROSS * around.size);
  const zoom = ZOOM_PITCH / step;
  const wanted = {
    width: Math.round(distance(region[0], region[1]) * zoom),
    height: Math.round(distance(region[0], region[3]) * zoom),
  };
  const sent = cutOut(photo, region, fitSize(wanted, session.limits));
  const strips = await ask(session, { images: [{ image: sent }], prompt: zoomPrompt(sent), schema: ZOOM_SCHEMA, effort: 'low', read: readStrips });
  const strip = bestStrip(strips);
  if (!strip) throw new AiError('not-found', 'Полоску легенды не удалось рассмотреть. Снимите её крупнее или обведите вручную.');
  const map = unitToQuad(region);
  return moveStrip(strip, (p) => map(p.x / sent.width, p.y / sent.height));
}

export function readStrips(answer: unknown, size: Size): Strip[] {
  const strips = asArray(asObject(answer, 'ответ').strips, 'strips').map((value) => readStrip(asObject(value, 'strip'), size));
  return onlyGood(strips, stripProblem);
}

/** Целая полоска важнее обрезанной, из равных — та, где больше квадратов. */
export function bestStrip(strips: Strip[]): Strip | undefined {
  const rank = (s: Strip): number => s.symbols.length + (s.whole ? 1000 : 0);
  return [...strips].sort((a, b) => rank(b) - rank(a))[0];
}

/* ---------- Геометрия ---------- */

const pitch = ({ first, last, symbols }: Strip): number => distance(first, last) / (symbols.length - 1);

function direction({ first, last }: Strip): Point {
  const length = distance(first, last);
  return { x: (last.x - first.x) / length, y: (last.y - first.y) / length };
}

const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;

/** Рамка [начало-верх, конец-верх, конец-низ, начало-низ] с запасом вдоль и поперёк. */
export function stripFrame(strip: Strip, marginAlong = 0, marginAcross = 0): Quad {
  const along = direction(strip);
  // Верх слева по ходу чтения: для строки слева направо это вверх по фото (y растёт вниз).
  const up = { x: along.y, y: -along.x };
  const end = pitch(strip) / 2 + marginAlong;
  const side = strip.size / 2 + marginAcross;
  const corner = ({ x, y }: Point, a: number, u: number): Point => ({
    x: x + along.x * a + up.x * u,
    y: y + along.y * a + up.y * u,
  });
  const { first, last } = strip;
  return [corner(first, -end, side), corner(last, end, side), corner(last, end, -side), corner(first, -end, -side)];
}

/** Пересчёт полоски в другие координаты. Преобразование — подобие, поэтому размер меняется как длина. */
export function moveStrip(strip: Strip, to: (p: Point) => Point): Strip {
  const first = to(strip.first);
  const last = to(strip.last);
  const scale = distance(first, last) / distance(strip.first, strip.last);
  return { ...strip, first, last, size: strip.size * scale };
}
