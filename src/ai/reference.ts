/**
 * Цветной образец страницы из конца книги: где сама картинка, где её полоска и какие в ней значки (ТЗ FR-36).
 * В кадр часто попадают края соседних образцов, поэтому модель перечисляет все, а выбирает код.
 */
import type { Point, Quad, RasterImage } from '../core/types.ts';
import { asArray, asObject, asPoint, listSchema, objectSchema, POINT_SCHEMA } from './answer.ts';
import { isUprightConvex, quadSize } from './geometry.ts';
import { fitSize, shrink } from './image.ts';
import type { Size } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { lookCloser, moveStrip, onlyGood, readStrip, STRIP_FIELDS, STRIP_PROPERTIES, stripFrame, stripProblem } from './strip.ts';
import type { Strip } from './strip.ts';
import { AiError } from './types.ts';
import type { ReferenceRecognition } from './types.ts';

interface Reference {
  picture: Quad;
  /** whole — образец виден целиком вместе с картинкой. */
  strip: Strip;
}

const SCHEMA = objectSchema({
  references: listSchema(
    objectSchema({
      top_left: POINT_SCHEMA,
      top_right: POINT_SCHEMA,
      bottom_right: POINT_SCHEMA,
      bottom_left: POINT_SCHEMA,
      ...STRIP_PROPERTIES,
    }),
  ),
});

const prompt = ({ width, height }: Size): string => `This photo is ${width}x${height} pixels. It shows colour references printed at the end of a colour-by-number colouring book. A reference is a finished picture printed in colour, with its own legend beside it: a straight strip of small coloured squares, separated by gaps, with one symbol printed inside each square. The strip runs along one side of the picture, outside it. Often a thin line is drawn around the picture and the strip together, and a page number is printed below.

The photo may be rotated by any angle. The strip may be turned relative to its picture, so its symbols can be sideways while the picture is upright.

Report every reference you can see, also partly visible ones, or an empty list if there is none. For each give:
- top_left, top_right, bottom_right, bottom_left: the corners of the coloured picture itself, as absolute pixel coordinates in this image. Leave out the white margin, the thin line around it and the strip. Top, bottom, left and right refer to the depicted scene viewed upright: if the photo is turned, top_left is still the corner that is top left in the scene. If a corner is outside the photo, give the nearest visible point.
${STRIP_FIELDS}
- fully_visible: false if the picture or its strip runs off the photo or is partly covered, otherwise true.`;

export async function findReference(session: Session, photo: RasterImage): Promise<ReferenceRecognition> {
  const sent = shrink(photo, fitSize(photo, session.limits));
  const found = await ask(session, { images: [{ image: sent }], prompt: prompt(sent), schema: SCHEMA, effort: 'medium', read: readReferences });
  // Целый важнее обрезанного, из равных — тот, что занимает больше места.
  const seen = found.sort((a, b) => Number(b.strip.whole) - Number(a.strip.whole) || area(b.picture) - area(a.picture))[0];
  if (!seen) throw new AiError('not-found', 'Цветной образец с полоской на фото не найден. Снимите его целиком, вместе с полоской, или обведите вручную.');

  const [sx, sy] = [photo.width / sent.width, photo.height / sent.height];
  const strip = await lookCloser(session, photo, moveStrip(seen.strip, ({ x, y }) => ({ x: x * sx, y: y * sy })), sx);
  const picture = seen.picture.map(({ x, y }) => ({ x: x * sx, y: y * sy })) as Quad;
  return { picture, strip: stripFrame(strip), symbols: strip.symbols, usage: session.meter.total() };
}

function readReferences(answer: unknown, size: Size): Reference[] {
  const found = asArray(asObject(answer, 'ответ').references, 'references').map((value): Reference => {
    const fields = asObject(value, 'reference');
    const corner = (name: string): Point => asPoint(fields[name], name, size);
    return {
      picture: [corner('top_left'), corner('top_right'), corner('bottom_right'), corner('bottom_left')],
      strip: readStrip(fields, size),
    };
  });
  return onlyGood(found, ({ picture, strip }) => (isUprightConvex(picture) ? stripProblem(strip) : 'углы картинки перепутаны'));
}

function area(quad: Quad): number {
  const { width, height } = quadSize(quad);
  return width * height;
}
