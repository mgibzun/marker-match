import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { recognizeLegend } from '../../src/ai/index.ts';
import type { Point, Quad, RasterImage, Rgb } from '../../src/core/types.ts';
import { aiError, answer, blank, blobs, box, eyes, fakeApi, farthest, fill, promptOf, sheet } from './helpers.ts';
import type { Call, Eyes } from './helpers.ts';

const SYMBOLS = [...'1234567890abcdefghjkmnp'];
/** Первый квадрат красный, последний синий, остальные серые: по ним «модель» находит концы полоски. */
const RED: Rgb = [220, 20, 20];
const BLUE: Rgb = [20, 20, 220];
const GREY: Rgb = [120, 120, 120];

interface Strip {
  /** Рамка по внешним краям: [начало-верх, конец-верх, конец-низ, начало-низ]. */
  quad: Quad;
  symbols: string[];
}

/** Рисует полоску с шагом step. Квадраты занимают 0,9 шага. */
function drawStrip(photo: RasterImage, origin: Point, degrees: number, step: number, symbols = SYMBOLS, first = RED, last = BLUE): Strip {
  const at = sheet(origin, degrees, step);
  const end = symbols.length - 1;
  symbols.forEach((_, i) => fill(photo, box(at, i, 0, 0.45, 0.45), i === 0 ? first : i === end ? last : GREY));
  return { quad: [at(-0.5, -0.45), at(end + 0.5, -0.45), at(end + 0.5, 0.45), at(-0.5, 0.45)], symbols };
}

const near = (a: Rgb, b: Rgb): boolean => a.every((v, i) => Math.abs(v - b[i]) < 60);

/** Что ответила бы модель, видя картинку: центры красного и синего квадратов в пикселях картинки. */
function see(image: RasterImage, symbols: string[], first = RED, last = BLUE): object {
  const seen = blobs(image);
  const centre = (color: Rgb): Point | undefined => seen.find((b) => near(b.rgb, color))?.centre;
  const [a, b] = [centre(first), centre(last)];
  assert.ok(a && b, 'концы полоски должны быть видны на отправленной картинке');
  const step = Math.hypot(a.x - b.x, a.y - b.y) / (symbols.length - 1);
  return { first_square: a, last_square: b, square_size: step * 0.9, symbols, fully_visible: true };
}

const zoomed = (call: Call): boolean => promptOf(call).includes('enlarged cut-out');

/** «Модель» честно отвечает по картинке. */
const honest = (view: Eyes, symbols = SYMBOLS) => (call: Call) => answer({ strips: [see(view.look(call), symbols)] });

async function recognize(t: TestContext, photo: RasterImage, view: Eyes, reply: Parameters<typeof fakeApi>[1]) {
  const calls = fakeApi(t, reply);
  return { result: await recognizeLegend(photo, view.context), calls };
}

test('крупная легенда на большом неквадратном фото: один запрос, рамка в пикселях исходного фото', async (t) => {
  const photo = blank(4000, 2250);
  const strip = drawStrip(photo, { x: 300, y: 1900 }, -2, 150);
  const view = eyes();
  const { result, calls } = await recognize(t, photo, view, honest(view));
  assert.equal(calls.length, 1);
  assert.deepEqual([view.images[0].width, view.images[0].height], [2576, 1449], 'фото уменьшено');
  assert.match(promptOf(calls[0]), /2576x1449 pixels/);
  assert.deepEqual(result.symbols, SYMBOLS);
  assert.ok(farthest(result.strip, strip.quad) < 5, `ошибка ${farthest(result.strip, strip.quad)}`);
  assert.deepEqual(result.usage, { model: 'claude-opus-5-6', requests: 1, inputTokens: 1000, outputTokens: 100, costUsd: 0.006 });
});

for (const degrees of [-90, 90, 180, 0, 37]) {
  test(`мелкая легенда под углом ${degrees}°: второй запрос по выпрямленному фрагменту`, async (t) => {
    const photo = blank(1200, 900);
    const at = sheet({ x: 600, y: 450 }, degrees, 24);
    const strip = drawStrip(photo, at(-11, 0), degrees, 24);
    const view = eyes();
    const { result, calls } = await recognize(t, photo, view, honest(view));
    assert.deepEqual(calls.map(zoomed), [false, true]);
    assert.ok(farthest(result.strip, strip.quad) < 1.5, `ошибка ${farthest(result.strip, strip.quad)}`);

    const cut = view.images[1];
    const { first_square: a, last_square: b } = see(cut, SYMBOLS) as { first_square: Point; last_square: Point };
    assert.ok(b.x - a.x > 0.8 * cut.width && Math.abs(b.y - a.y) < 3, 'на фрагменте полоска идёт слева направо');
    assert.ok((b.x - a.x) / 22 > 65, 'и увеличена');
    assert.equal(result.usage.requests, 2);
  });
}

test('фрагмент оказался перевёрнутым: он вырезается заново', async (t) => {
  const photo = blank(1200, 900);
  const strip = drawStrip(photo, { x: 900, y: 500 }, 180, 24);
  const view = eyes();
  const { result, calls } = await recognize(t, photo, view, (call) => {
    const strip = see(view.look(call), SYMBOLS) as { first_square: Point; last_square: Point };
    // На обзоре модель перепутала начало и конец.
    if (!zoomed(call)) [strip.first_square, strip.last_square] = [strip.last_square, strip.first_square];
    return answer({ strips: [strip] });
  });
  assert.deepEqual(calls.map(zoomed), [false, true, true]);
  assert.ok(farthest(result.strip, strip.quad) < 1.5);
});

test('полоска не поместилась во фрагмент: он вырезается с большим запасом', async (t) => {
  const photo = blank(1200, 900);
  const strip = drawStrip(photo, { x: 200, y: 500 }, 0, 24);
  const view = eyes();
  const { result, calls } = await recognize(t, photo, view, (call) => {
    const image = view.look(call);
    // На обзоре замечены только первые 18 квадратов из 23.
    if (!zoomed(call)) {
      return answer({
        strips: [{ first_square: { x: 200, y: 500 }, last_square: { x: 200 + 17 * 24, y: 500 }, square_size: 22, symbols: SYMBOLS.slice(0, 18), fully_visible: true }],
      });
    }
    if (blobs(image).some((b) => near(b.rgb, BLUE))) return answer({ strips: [see(image, SYMBOLS)] });
    const grey = blobs(image).map((b) => b.centre).sort((a, b) => a.x - b.x);
    return answer({
      strips: [{ first_square: grey[0], last_square: grey.at(-1), square_size: 65, symbols: SYMBOLS.slice(0, grey.length), fully_visible: false }],
    });
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(result.symbols, SYMBOLS);
  assert.ok(farthest(result.strip, strip.quad) < 1.5);
});

test('полоска обрезана краем самого фото: третьего запроса нет', async (t) => {
  const photo = blank(1200, 900);
  drawStrip(photo, { x: 200, y: 500 }, 0, 24);
  const view = eyes();
  const { calls } = await recognize(t, photo, view, (call) => answer({ strips: [{ ...see(view.look(call), SYMBOLS), fully_visible: false }] }));
  assert.equal(calls.length, 2);
});

test('разворот с двумя легендами: берётся та, что видна целиком', async (t) => {
  const photo = blank(2400, 1200);
  const [green, violet]: Rgb[] = [[20, 160, 20], [150, 20, 150]];
  const long = [...SYMBOLS, 'q', 'r'];
  drawStrip(photo, { x: 100, y: 200 }, 0, 80, long, green, violet);
  const whole = drawStrip(photo, { x: 100, y: 900 }, 0, 90);
  const view = eyes();
  const { result, calls } = await recognize(t, photo, view, (call) => {
    const image = view.look(call);
    return answer({ strips: [{ ...see(image, long, green, violet), fully_visible: false }, see(image, SYMBOLS)] });
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(result.symbols, SYMBOLS);
  assert.ok(farthest(result.strip, whole.quad) < 3);
});

test('обрывок соседней легенды с негодными данными не мешает целой', async (t) => {
  const photo = blank(2400, 1200);
  drawStrip(photo, { x: 100, y: 900 }, 0, 90);
  const view = eyes();
  const { result, calls } = await recognize(t, photo, view, (call) => {
    const good = see(view.look(call), SYMBOLS);
    return answer({ strips: [{ ...good, symbols: ['1'] }, good] });
  });
  assert.equal(calls.length, 1);
  assert.equal(result.symbols.length, 23);
});

test('значки передаются как напечатаны: пропуски, повторы и нечитаемые не исправляются', async (t) => {
  const odd = ['1', '2', '4', '4', '?', 'a', 'i'];
  const photo = blank(1200, 600);
  drawStrip(photo, { x: 200, y: 300 }, 0, 100, odd);
  const view = eyes();
  const { result } = await recognize(t, photo, view, honest(view, odd));
  assert.deepEqual(result.symbols, odd);
});

test('легенды на фото нет: понятная ошибка, а не пустой результат', async (t) => {
  const calls = fakeApi(t, () => answer({ strips: [] }));
  await assert.rejects(recognizeLegend(blank(300, 200), eyes().context), aiError('not-found', /не найдена/));
  assert.equal(calls.length, 1);
});

test('на увеличенном фрагменте легенды не оказалось: тоже not-found', async (t) => {
  const photo = blank(1200, 900);
  drawStrip(photo, { x: 200, y: 500 }, 0, 24);
  const view = eyes();
  const reply = honest(view);
  const calls = fakeApi(t, (call) => (zoomed(call) ? answer({ strips: [] }) : reply(call)));
  await assert.rejects(recognizeLegend(photo, view.context), aiError('not-found', /обведите вручную/));
  assert.equal(calls.length, 2);
});

test('неправдоподобная полоска: вопрос задаётся ещё раз, потом bad-output', async (t) => {
  const line = { first_square: { x: 100, y: 100 }, last_square: { x: 900, y: 100 }, square_size: 40, symbols: SYMBOLS, fully_visible: true };
  const photo = blank(1200, 600);
  const bad: [object, RegExp][] = [
    [{ ...line, symbols: SYMBOLS.slice(0, 3) }, /не вяжется/],
    [{ ...line, last_square: line.first_square }, /не вяжется/],
    [{ ...line, square_size: 0 }, /не вяжется/],
    [{ ...line, square_size: -40 }, /не вяжется/],
    [{ ...line, symbols: ['1'] }, /меньше двух/],
    [{ ...line, symbols: ['1', '', '3'] }, /значок/],
    [{ ...line, symbols: ['1', 2, '3'] }, /не строка/],
    [{ ...line, first_square: [1, 2] }, /не объект/],
    [{ ...line, fully_visible: 'yes' }, /не логическое/],
  ];
  for (const [strip, reason] of bad) {
    const calls = fakeApi(t, () => answer({ strips: [strip] }));
    await assert.rejects(recognizeLegend(photo, eyes().context), aiError('bad-output', reason));
    assert.equal(calls.length, 2);
  }
});
