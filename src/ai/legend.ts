/** Легенда страницы: где полоска цветных квадратов и какие в них значки (ТЗ FR-24). */
import type { RasterImage } from '../core/types.ts';
import { listSchema, objectSchema } from './answer.ts';
import { fitSize, shrink } from './image.ts';
import type { Size } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { bestStrip, lookCloser, moveStrip, readStrips, STRIP_FIELDS, STRIP_PROPERTIES, stripFrame } from './strip.ts';
import { AiError } from './types.ts';
import type { LegendRecognition } from './types.ts';

const SCHEMA = objectSchema({ strips: listSchema(objectSchema(STRIP_PROPERTIES)) });

const prompt = ({ width, height }: Size): string => `This photo is ${width}x${height} pixels. It shows a page of a colour-by-number colouring book. The page has a legend: a straight strip of coloured squares in one line, with one small symbol printed inside each square.

The photo may be rotated by any angle, so the strip can run in any direction and its symbols can be sideways or upside down. The picture itself also contains many tiny symbols: ignore them.

Report every legend strip you can see. An open book may show two pages with a strip on each; when the sequence starts again from 1, that is another strip. Return an empty list if there is no such strip. For each strip give:
${STRIP_FIELDS}
- fully_visible: false if the strip runs off the photo or part of it is covered, otherwise true.`;

export async function findLegend(session: Session, photo: RasterImage): Promise<LegendRecognition> {
  const sent = shrink(photo, fitSize(photo, session.limits));
  const strips = await ask(session, { images: [{ image: sent }], prompt: prompt(sent), schema: SCHEMA, effort: 'medium', read: readStrips });
  const seen = bestStrip(strips);
  if (!seen) throw new AiError('not-found', 'Полоска легенды на фото не найдена. Снимите её крупнее или обведите вручную.');

  const [sx, sy] = [photo.width / sent.width, photo.height / sent.height];
  const strip = await lookCloser(session, photo, moveStrip(seen, ({ x, y }) => ({ x: x * sx, y: y * sy })), sx);
  return { strip: stripFrame(strip), symbols: strip.symbols, usage: session.meter.total() };
}
