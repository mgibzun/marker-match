import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeReference } from '../../src/ai/index.ts';
import type { Point, Quad, RasterImage, Rgb } from '../../src/core/types.ts';
import { aiError, answer, blank, box, eyes, fakeApi, farthest, fill, sheet } from './helpers.ts';
import { centreOf, drawStrip, see, SYMBOLS, zoomed } from './strip-scene.ts';

/** Углы картинки отмечены цветными квадратами: [верх-лево, верх-право, низ-право, низ-лево]. */
const CORNERS: Rgb[] = [[20, 160, 20], [160, 20, 160], [20, 160, 160], [160, 120, 20]];

/** Картинка 10×7 шагов и полоска под ней, вся сцена повёрнута на degrees. */
function drawReference(photo: RasterImage, origin: Point, degrees: number, unit: number, step: number): { picture: Quad; strip: Quad } {
  const at = sheet(origin, degrees, unit);
  const picture: Quad = [at(0, 0), at(10, 0), at(10, 7), at(0, 7)];
  const marks: [number, number][] = [[0, 0], [10, 0], [10, 7], [0, 7]];
  marks.forEach(([u, v], i) => fill(photo, box(at, u, v, 0.2, 0.2), CORNERS[i]));
  return { picture, strip: drawStrip(photo, at(0.5, 8), degrees, step).quad };
}

const seePicture = (image: RasterImage): object => {
  const [top_left, top_right, bottom_right, bottom_left] = CORNERS.map((color) => centreOf(image, color));
  return { top_left, top_right, bottom_right, bottom_left };
};
const seeAll = (image: RasterImage): object => ({ ...seePicture(image), ...see(image, SYMBOLS) });

for (const degrees of [0, 90, 180, -93]) {
  test(`образец под углом ${degrees}°: рамки в пикселях исходного фото, мелкая полоска перечитана`, async (t) => {
    const photo = blank(3000, 3400);
    const at = sheet({ x: 1500, y: 1700 }, degrees, 100);
    const truth = drawReference(photo, at(-10, -8), degrees, 200, 60);
    const view = eyes();
    const calls = fakeApi(t, (call) => {
      const image = view.look(call);
      return answer(zoomed(call) ? { strips: [see(image, SYMBOLS)] } : { references: [seeAll(image)] });
    });
    const result = await recognizeReference(photo, view.context);
    assert.deepEqual(calls.map(zoomed), [false, true]);
    assert.ok(view.images[0].width < photo.width, 'обзор уменьшен');
    assert.ok(farthest(result.picture, truth.picture) < 5, `картинка: ${farthest(result.picture, truth.picture)}`);
    assert.ok(farthest(result.strip, truth.strip) < 3, `полоска: ${farthest(result.strip, truth.strip)}`);
    assert.deepEqual(result.symbols, SYMBOLS);
    assert.equal(result.usage.requests, 2);
  });
}

/* ---------- Выбор и ошибки: пиксели не важны, ответы заданы числами ---------- */

const PHOTO = blank(1200, 1200);

/** Образец с картинкой size×size и крупной полоской под ней. */
function reference(x: number, y: number, size: number, fully_visible = true): Record<string, unknown> {
  return {
    top_left: { x, y },
    top_right: { x: x + size, y },
    bottom_right: { x: x + size, y: y + size },
    bottom_left: { x, y: y + size },
    first_square: { x: x + 25, y: y + size + 40 },
    last_square: { x: x + 25 + 3 * 60, y: y + size + 40 },
    square_size: 50,
    symbols: ['1', '2', '3', '4'],
    fully_visible,
  };
}

test('из нескольких образцов берётся целый, из целых — самый крупный', async (t) => {
  const [cut, small, large] = [reference(0, 0, 900, false), reference(0, 0, 250), reference(400, 400, 500)];
  for (const [references, x] of [[[cut, small, large], 400], [[small, cut], 0], [[large, small], 400]] as [object[], number][]) {
    fakeApi(t, () => answer({ references }));
    const { picture } = await recognizeReference(PHOTO, eyes().context);
    assert.equal(picture[0].x, x);
    assert.ok(picture[1].x - picture[0].x < 900, 'обрезанный не выбран');
  }
});

test('обрывок соседнего образца с негодными данными не мешает целому', async (t) => {
  const scrap = { ...reference(0, 0, 100, false), symbols: [] };
  const calls = fakeApi(t, () => answer({ references: [scrap, reference(400, 400, 500)] }));
  assert.equal((await recognizeReference(PHOTO, eyes().context)).picture[0].x, 400);
  assert.equal(calls.length, 1);
});

test('образца нет — not-found; зеркальные углы и негодная полоска — вторая попытка с объяснением, затем bad-output', async (t) => {
  fakeApi(t, () => answer({ references: [] }));
  await assert.rejects(recognizeReference(PHOTO, eyes().context), aiError('not-found', /Цветной образец/));

  const good = reference(100, 100, 500);
  const bad: [object, RegExp][] = [
    [{ ...good, top_left: good.top_right, top_right: good.top_left }, /углы картинки перепутаны/],
    [{ ...good, symbols: ['1'] }, /меньше двух/],
    [{ ...good, top_left: null }, /top_left: не объект/],
  ];
  for (const [value, reason] of bad) {
    const calls = fakeApi(t, () => answer({ references: [value] }));
    await assert.rejects(recognizeReference(PHOTO, eyes().context), aiError('bad-output', reason));
    assert.deepEqual(calls.map(({ body }) => body.messages.length), [1, 1]);
    const texts = calls.map(({ body }) => body.messages[0].content.map((block) => (block.type === 'text' ? block.text : '')).join('\n'));
    assert.doesNotMatch(texts[0], /rejected/);
    assert.match(texts[1], /rejected by an automatic check/);
    assert.match(texts[1], reason);
  }
});
