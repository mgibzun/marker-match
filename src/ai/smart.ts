/**
 * Умный подбор (ТЗ FR-37): маркеры выбирает модель, глядя на цветной образец целиком.
 *
 * Обычный подбор сравнивает каждый цвет полоски отдельно и не знает, что им закрашено.
 * Модель видит волосы, кожу, ткань и металл, а цвета получает числами, измеренными ядром.
 * Выбирает она только из переданных кандидатов, и каждый ответ проверяет код.
 * Плашки кандидатов картинкой проверены на странице 6 и не помогли: выбор тот же, запрос дороже.
 */
import { srgbToLab } from '../core/index.ts';
import type { RasterImage, Rgb } from '../core/types.ts';
import { asArray, asInteger, asObject, asString, InvalidAnswer, listSchema, objectSchema } from './answer.ts';
import { fitSize, shrink } from './image.ts';
import { ask } from './session.ts';
import type { Session } from './session.ts';
import { AiError } from './types.ts';
import type { SmartMatchCandidate, SmartMatchItem, SmartMatchPick, SmartMatchRequest, SmartMatchResult } from './types.ts';

/** Причина на случай, если модель сменила маркер и промолчала. Терять из-за этого весь ответ незачем. */
const NO_REASON = 'Так картинка целиком ближе к образцу.';
/** Больше ошибок в одном сообщении модели не помогут. */
const MAX_PROBLEMS = 6;

const SCHEMA = objectSchema({
  // Стоит первым: заставляет сравнить картинки, а не только числа. Наружу не отдаётся.
  mismatches: listSchema({ type: 'string' }),
  picks: listSchema(
    objectSchema({
      symbol: { type: 'string' },
      // Стоит до выбора: сначала понять, что закрашено, потом выбирать.
      paints: { type: 'string' },
      marker: { type: 'integer' },
      reason: { type: 'string' },
    }),
  ),
  note: { type: ['string', 'null'] },
});

export async function matchSmart(session: Session, request: SmartMatchRequest): Promise<SmartMatchResult> {
  const { picture, currentPreview, items } = request;
  const stuck = items.find((item) => item.locked === null && !item.candidates.length);
  if (stuck) throw new AiError('other', `Для значка ${stuck.symbol} нет ни одного маркера на выбор.`);

  const labels = labelsOf(items);
  const { picks, note } = await ask(session, {
    images: [
      { caption: 'The printed reference:', image: fitted(session, picture) },
      { caption: 'The same picture painted with the markers chosen now (a simulation):', image: fitted(session, currentPreview) },
    ],
    prompt: prompt(request, labels),
    schema: SCHEMA,
    // low не дешевле: ответ почти весь состоит из текста, а выбор заметно менее устойчив.
    effort: 'medium',
    read: (answer) => readPicks(answer, request, labels),
  });
  return { picks, note, usage: session.meter.total() };
}

const fitted = (session: Session, image: RasterImage): RasterImage => shrink(image, fitSize(image, session.limits));

/** Значки, по которым строку можно узнать в ответе. Повторы и «?» получают номер. */
function labelsOf(items: SmartMatchItem[]): string[] {
  const symbols = items.map((item) => item.symbol);
  return symbols.map((s, i) => (symbols.indexOf(s) === symbols.lastIndexOf(s) ? s : `${s}#${i + 1}`));
}

/** Из чего на деле можно выбрать: маркеры, закреплённые за другими значками, при unique заняты. */
function choices({ locked, candidates }: SmartMatchItem, { items, unique }: SmartMatchRequest): SmartMatchCandidate[] {
  if (locked !== null) return candidates.filter((c) => c.markerNumber === locked);
  if (!unique) return candidates;
  const taken = new Set(items.map((item) => item.locked));
  return candidates.filter((c) => !taken.has(c.markerNumber));
}

/* ---------- Вопрос ---------- */

function prompt(request: SmartMatchRequest, labels: string[]): string {
  const { items, unique } = request;
  const lines = items.map((item, i) => {
    const share = item.share * 100;
    const head = `${labels[i]}: ${describe(item.rgb)}, ${share >= 0.1 ? `${share.toFixed(share < 10 ? 1 : 0)}%` : 'under 0.1%'} of the picture`;
    if (item.locked !== null) return `${head}. FIXED by the painter: ${item.locked}`;
    const list = choices(item, request).map((c) => {
      const name = c.name ? ` "${c.name}"` : '';
      return `  ${c.markerNumber}${name} ${describe(c.rgb)}, difference ${c.deltaE.toFixed(0)}${c.markerNumber === item.current ? ' <- chosen now' : ''}`;
    });
    return `${head}. Choose from:\n${list.join('\n')}`;
  });

  return `You choose acrylic paint markers for a colour-by-number page. The reference shows how the finished page should look. Each symbol stands for one colour of the picture, and everything marked with it is painted with one marker. The painter's set has no exact match for most colours. A program has already chosen the nearest marker for each colour separately, without knowing what is depicted. Your job is to choose so that the finished page as a whole reads like the reference.

First look at the images and work out what each symbol paints: find its colour in the reference and use its share of the area. Think in objects (hair, skin, fabric, metal, background, outlines) and see which symbols are the light, the middle and the shadow tone of the same object. Then choose one marker for every symbol from its own list.

What matters, most important first:
1. Dark stays dark and light stays light. A tone that looks almost black in the reference must still look almost black next to its neighbours. Within one object the order from light to dark must not change, and the steps between its tones should feel similar.
2. Neutral stays neutral, colourful stays colourful. Grey or black must not turn into brown, green or blue. A clean, glowing colour must not turn into a dull, brownish or greyish one. Judge a colour by how it looks inside the picture, not on its own: the same paint glows next to dark colours and looks dull next to bright ones. When nothing is close, a clean marker of the same hue that is clearly lighter reads better than a muddy one with a smaller difference.
3. What reads as gold, skin, hair, leaves or sky in the reference must still read as that, and must stay distinct from what surrounds it.
4. Light and shadow of one object belong to the same hue family.
5. Parts that are clearly separate in the reference stay clearly separate.
Large areas weigh more than small ones, but small accents that catch the eye (metal, eyes, lips) matter too. A large area, above all the background, must not become more vivid or brighter than in the reference, or it will drown the figures: there a slightly quieter marker is the better compromise. Keep the marker chosen now unless another one makes the page visibly closer to the reference.

Colours are given as hex and as L (lightness, 0 black to 100 white), C (colourfulness: under 8 looks grey, over 50 is vivid) and h (hue angle: 0 pinkish red, 50 orange, 90 yellow, 150 green, 200 turquoise, 270 blue, 320 purple; meaningless when C is low). "Difference" is CIEDE2000: under 3 is hardly visible, over 10 is obvious. The reference was photographed indoors and the markers in sunlight, so a small common shift in lightness means nothing, while relations between tones are reliable. Marker names come from the manufacturer and are often misleading: trust the numbers.

${lines.join('\n\n')}

${unique ? 'Every marker may be used for one symbol only: no number may appear twice in your answer.' : 'The same marker may be used for several symbols.'} For a FIXED symbol return its fixed marker.

Answer in this order. First mismatches: go over the picture object by object, small accents included, and note in English every part whose colour would look noticeably different in the simulation, naming both looks in words, for example "belt: warm red in the reference, dusty pink now". Then picks, one for every symbol, in the order of the list, which repair these mismatches as far as the lists allow:
- symbol: as written in the list.
- paints: what it paints in the picture, a few words in English.
- marker: the number of the chosen marker, taken from the list of this symbol.
- reason: one short sentence in Russian for a person who paints for pleasure: what part of the picture it is and why this marker suits it better. Plain everyday words, no numbers, no terms such as hue, saturation or contrast. An empty string if you keep the marker chosen now.
Last, note: one or two plain sentences in Russian about what will still look different from the reference because the set has nothing closer, or null if there is nothing important to say.`;
}

function describe(rgb: Rgb): string {
  const [l, a, b] = srgbToLab(rgb);
  const hue = (Math.round((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;
  const hex = rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  return `#${hex} L${l.toFixed(0)} C${Math.hypot(a, b).toFixed(0)} h${hue}`;
}

/* ---------- Ответ ---------- */

/** Проверяет ответ целиком и называет сразу все ошибки: модель исправляет их за одну попытку. */
function readPicks(answer: unknown, request: SmartMatchRequest, labels: string[]): { picks: SmartMatchPick[]; note: string | null } {
  const fields = asObject(answer, 'ответ');
  const chosen = new Map<string, { marker: number; reason: string }>();
  const problems: string[] = [];
  for (const value of asArray(fields.picks, 'picks')) {
    const pick = asObject(value, 'pick');
    const label = asString(pick.symbol, 'symbol');
    if (!labels.includes(label)) problems.push(`значка «${label}» нет в списке`);
    else if (chosen.has(label)) problems.push(`значок ${label} встретился дважды`);
    chosen.set(label, { marker: asInteger(pick.marker, 'marker', 0, 99_999), reason: asString(pick.reason, 'reason') });
  }

  const owners = new Map<number, string>();
  const picks = request.items.map((item, i): SmartMatchPick => {
    const label = labels[i];
    const pick = chosen.get(label);
    if (!pick) {
      problems.push(`для значка ${label} нет маркера`);
      return { symbol: item.symbol, markerNumber: 0, reason: '' };
    }
    const { marker } = pick;
    const owner = owners.get(marker);
    if (item.locked !== null && marker !== item.locked) problems.push(`значок ${label}: закреплён маркер ${item.locked}, а не ${marker}`);
    else if (item.locked === null && !item.candidates.some((c) => c.markerNumber === marker)) problems.push(`значок ${label}: маркера ${marker} нет среди его кандидатов`);
    else if (request.unique && owner !== undefined) problems.push(`маркер ${marker} выбран и для ${owner}, и для ${label}`);
    owners.set(marker, label);
    const changed = marker !== item.current && item.locked === null;
    return { symbol: item.symbol, markerNumber: marker, reason: changed ? pick.reason || NO_REASON : '' };
  });
  if (problems.length) throw new InvalidAnswer(problems.slice(0, MAX_PROBLEMS).join('; '));
  const note = fields.note === null ? null : asString(fields.note, 'note') || null;
  return { picks, note };
}
