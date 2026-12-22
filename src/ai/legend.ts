/**
 * Легенда страницы: где полоска цветных квадратов и какие в них значки (ТЗ FR-24).
 *
 * Модель называет центры первого и последнего квадрата и размер квадрата. Рамку по ним строит код:
 * «верх» однозначно следует из направления чтения, поэтому его модель не определяет.
 * Если квадраты на фото мелкие, полоска вырезается, выпрямляется, увеличивается
 * и читается ещё раз: и значки, и границы на таком фрагменте точнее.
 */
import type { Point, Quad, RasterImage } from '../core/types.ts';
import { asArray, asBoolean, asNumber, asObject, asPoint, asString, InvalidAnswer, listSchema, objectSchema, POINT_SCHEMA } from './answer.ts';
import { distance, unitToQuad } from './geometry.ts';
import { cutOut, fitSize, shrink } from './image.ts';
import type { Size } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { AiError } from './types.ts';
import type { LegendRecognition } from './types.ts';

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

interface Strip {
  /** Центры первого и последнего квадратов в порядке чтения. */
  first: Point;
  last: Point;
  /** Размер квадрата поперёк полоски. */
  size: number;
  symbols: string[];
  whole: boolean;
}

export async function findLegend(session: Session, photo: RasterImage): Promise<LegendRecognition> {
  const sent = shrink(photo, fitSize(photo, session.limits));
  const scale = photo.width / sent.width;
  const seen = best(await askStrips(session, sent, overviewPrompt(sent), 'medium'));
  if (!seen) throw new AiError('not-found', 'Полоска легенды на фото не найдена. Снимите её крупнее или обведите вручную.');

  let strip = move(seen, ({ x, y }) => ({ x: x * scale, y: (y * photo.height) / sent.height }));
  if (Math.min(pitch(seen), seen.size) < READABLE_PITCH) strip = await zoomIn(session, photo, strip);
  return { strip: frame(strip), symbols: strip.symbols, usage: session.meter.total() };
}

/** Второй взгляд на выпрямленный и увеличенный фрагмент. Повторяется один раз, если фрагмент вырезан неудачно. */
async function zoomIn(session: Session, photo: RasterImage, seen: Strip): Promise<Strip> {
  const first = await readZoomed(session, photo, seen, MARGIN_ALONG);
  // Вверх ногами легко спутать 6 и 9, d и p, n и u, поэтому перевёрнутый фрагмент перечитываем.
  const reversed = dot(direction(first), direction(seen)) < 0;
  // Если полоска обрывается на краю самого фото, расширять фрагмент некуда.
  const cutOff = !first.whole && seen.whole;
  if (!reversed && !cutOff) return first;
  return readZoomed(session, photo, first, cutOff ? MARGIN_ALONG_WIDE : MARGIN_ALONG);
}

async function readZoomed(session: Session, photo: RasterImage, around: Strip, marginAlong: number): Promise<Strip> {
  const step = pitch(around);
  const region = frame(around, marginAlong * step, MARGIN_ACROSS * around.size);
  const zoom = ZOOM_PITCH / step;
  const wanted = {
    width: Math.round(distance(region[0], region[1]) * zoom),
    height: Math.round(distance(region[0], region[3]) * zoom),
  };
  const sent = cutOut(photo, region, fitSize(wanted, session.limits));
  const strip = best(await askStrips(session, sent, zoomPrompt(sent), 'low'));
  if (!strip) throw new AiError('not-found', 'Полоску легенды не удалось рассмотреть. Снимите её крупнее или обведите вручную.');
  const map = unitToQuad(region);
  return move(strip, (p) => map(p.x / sent.width, p.y / sent.height));
}

/* ---------- Вопрос и ответ ---------- */

const SCHEMA = objectSchema({
  strips: listSchema(
    objectSchema({
      first_square: POINT_SCHEMA,
      last_square: POINT_SCHEMA,
      square_size: { type: 'number' },
      symbols: listSchema({ type: 'string' }),
      fully_visible: { type: 'boolean' },
    }),
  ),
});

// Вопросы на английском: так они вдвое короче в токенах.
const FIELDS = `- first_square and last_square: the centres of the first and of the last square in reading order, as absolute pixel coordinates in this image (x grows to the right, y grows downwards). The first square is the one where the sequence begins, normally the symbol 1.
- square_size: the size of one square in pixels, measured across the strip.
- symbols: the symbols in reading order from first_square to last_square, exactly one entry per square, so the number of entries equals the number of squares. They are digits and lowercase Latin letters. The usual sequence is 1 2 3 4 5 6 7 8 9 0 a b c d e f g h j k m n p q r s t u v w x y z (without i, l, o) and it stops wherever the strip ends, but report what is actually printed, even where it differs. Write ? for a symbol that cannot be read.`;

const overviewPrompt = ({ width, height }: Size): string => `This photo is ${width}x${height} pixels. It shows a page of a colour-by-number colouring book. The page has a legend: a straight strip of coloured squares in one line, with one small symbol printed inside each square.

The photo may be rotated by any angle, so the strip can run in any direction and its symbols can be sideways or upside down. The picture itself also contains many tiny symbols: ignore them.

Report every legend strip you can see. An open book may show two pages with a strip on each; when the sequence starts again from 1, that is another strip. Return an empty list if there is no such strip. For each strip give:
${FIELDS}
- fully_visible: false if the strip runs off the photo or part of it is covered, otherwise true.`;

const zoomPrompt = ({ width, height }: Size): string => `This image is ${width}x${height} pixels. It is an enlarged cut-out from a photo of a colouring book page, made around the page legend: a strip of coloured squares in one line, with one symbol printed inside each square. The strip is roughly horizontal. It normally reads from left to right, but it can also be upside down, and then the first square is on the right.

Report this strip. If a piece of another strip is also visible near an edge (the sequence starts again from 1), leave that piece out. Return an empty list if there is no strip. Give:
${FIELDS}
- fully_visible: false if the strip continues beyond the edge of this image, otherwise true.`;

function askStrips(session: Session, image: RasterImage, prompt: string, effort: 'low' | 'medium'): Promise<Strip[]> {
  return ask(session, { image, prompt, schema: SCHEMA, effort, read: readStrips });
}

function readStrips(answer: unknown, size: Size): Strip[] {
  const strips = asArray(asObject(answer, 'ответ').strips, 'strips').map((value) => {
    const fields = asObject(value, 'strip');
    return {
      first: asPoint(fields.first_square, 'first_square', size),
      last: asPoint(fields.last_square, 'last_square', size),
      size: asNumber(fields.square_size, 'square_size'),
      symbols: asArray(fields.symbols, 'symbols').map((s) => asString(s, 'symbol')),
      whole: asBoolean(fields.fully_visible, 'fully_visible'),
    };
  });
  // Обрывок чужой легенды может не пройти проверку, это не повод отвергать целую.
  const problems = strips.map(problemOf);
  const good = strips.filter((_, i) => !problems[i]);
  if (strips.length && !good.length) throw new InvalidAnswer(problems[0]);
  return good;
}

/** Пустая строка — полоска правдоподобна. */
function problemOf(strip: Strip): string {
  if (strip.symbols.length < 2) return 'в легенде меньше двух квадратов';
  if (strip.symbols.some((s) => s.length < 1 || s.length > 2)) return 'значок не из одного-двух символов';
  const aspect = pitch(strip) / strip.size;
  return aspect >= MIN_ASPECT && aspect <= MAX_ASPECT ? '' : 'число квадратов не вяжется с размером полоски';
}

/** Целая полоска важнее обрезанной, из равных — та, где больше квадратов. */
function best(strips: Strip[]): Strip | undefined {
  const rank = (s: Strip): number => s.symbols.length + (s.whole ? 1000 : 0);
  return [...strips].sort((a, b) => rank(b) - rank(a))[0];
}

/* ---------- Геометрия полоски ---------- */

const pitch = ({ first, last, symbols }: Strip): number => distance(first, last) / (symbols.length - 1);

function direction({ first, last }: Strip): Point {
  const length = distance(first, last);
  return { x: (last.x - first.x) / length, y: (last.y - first.y) / length };
}

const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;

/** Рамка [начало-верх, конец-верх, конец-низ, начало-низ] с запасом вдоль и поперёк. */
function frame(strip: Strip, marginAlong = 0, marginAcross = 0): Quad {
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
function move(strip: Strip, to: (p: Point) => Point): Strip {
  const first = to(strip.first);
  const last = to(strip.last);
  const scale = distance(first, last) / distance(strip.first, strip.last);
  return { ...strip, first, last, size: strip.size * scale };
}
