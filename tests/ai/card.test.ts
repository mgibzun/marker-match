import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCells, splitGrid, stitch } from '../../src/ai/card.ts';
import { recognizeCard } from '../../src/ai/index.ts';
import type { CardCellRecognition } from '../../src/ai/types.ts';
import type { Point } from '../../src/core/types.ts';
import { drawCard, honest, isPart, numbers, seeGrid } from './card-scene.ts';
import { aiError, answer, blank, eyes, fakeApi, farthest } from './helpers.ts';

/* ---------- Полный путь ---------- */

test('карточка 6×12 на большом повёрнутом фото: сетка в пикселях фото, все 72 подписи на местах', async (t) => {
  const { photo, grid } = drawCard([2400, 3200], { x: 1680, y: 400 }, 88, 190);
  const view = eyes();
  const calls = fakeApi(t, honest(view, grid));
  const result = await recognizeCard(photo, view.context);

  assert.deepEqual(calls.map(isPart), [false, true, true, true, true]);
  assert.ok(view.images[0].height < 2577 && view.images[0].width < photo.width, 'обзор уменьшен');
  assert.deepEqual([result.grid.rows, result.grid.cols], [6, 12]);
  assert.ok(farthest(result.grid.corners, grid.corners) < 6, `ошибка ${farthest(result.grid.corners, grid.corners)}`);
  assert.deepEqual(result.cells.map((c) => c.number), numbers(72));
  assert.ok(result.cells.every((c) => !c.unsure && c.name === `Colour ${c.number}`));
  assert.deepEqual(result.usage, { model: 'claude-opus-5-6', requests: 5, inputTokens: 5000, outputTokens: 500, costUsd: 0.03 });
  assert.deepEqual(calls.map(({ body }) => body.output_config.effort), ['medium', 'low', 'low', 'low', 'low']);
});

test('мелкая карточка увеличивается, фрагменты укладываются в пределы изображения', async (t) => {
  const { photo, grid } = drawCard([960, 700], { x: 60, y: 120 }, 1, 72);
  const view = eyes();
  fakeApi(t, honest(view, grid));
  const { cells } = await recognizeCard(photo, view.context);
  assert.deepEqual(cells.map((c) => c.number), numbers(72));
  for (const { width, height } of view.images.slice(1)) {
    assert.ok(width > 1400, `ширина ${width}`);
    assert.ok(Math.ceil(width / 28) * Math.ceil(height / 28) <= 4784);
  }
});

test('модель ошиблась в числе столбцов: ядро находит обычную сетку 6×12', async (t) => {
  const { photo, grid } = drawCard([1000, 700], { x: 80, y: 120 }, 0, 75);
  const view = eyes();
  const reply = honest(view, grid);
  fakeApi(t, (call) => (isPart(call) ? reply(call) : answer({ cards: [{ ...seeGrid(view.look(call), grid), cols: 11 }] })));
  const { grid: found, cells } = await recognizeCard(photo, view.context);
  assert.deepEqual([found.rows, found.cols], [6, 12]);
  assert.deepEqual(cells.map((c) => c.number), numbers(72));
});

test('карточка другого размера читается с сеткой, которую назвала модель', async (t) => {
  const { photo, grid } = drawCard([1000, 700], { x: 100, y: 100 }, 0, 110, 4, 7);
  const view = eyes();
  const calls = fakeApi(t, honest(view, grid));
  const result = await recognizeCard(photo, view.context);
  assert.deepEqual([result.grid.rows, result.grid.cols, calls.length], [4, 7, 5]);
  assert.deepEqual(result.cells.map((c) => c.number), numbers(28));
});

test('карточки на фото нет или её углы перепутаны', async (t) => {
  let calls = fakeApi(t, () => answer({ cards: [] }));
  await assert.rejects(recognizeCard(blank(300, 200), eyes().context), aiError('not-found', /не найдена/));
  assert.equal(calls.length, 1);

  const { photo, grid } = drawCard([1000, 700], { x: 80, y: 120 }, 0, 75);
  const view = eyes();
  calls = fakeApi(t, (call) => {
    const card = seeGrid(view.look(call), grid) as { top_left: Point; top_right: Point };
    return answer({ cards: [{ ...card, top_left: card.top_right, top_right: card.top_left }] });
  });
  await assert.rejects(recognizeCard(photo, view.context), aiError('bad-output', /углы/));
  assert.equal(calls.length, 2);
});

/* ---------- Деление, сшивка, проверка ---------- */

test('сетка делится на фрагменты без пропусков и наложений', () => {
  assert.deepEqual(splitGrid({ rows: 6, cols: 12 }), [
    { row: 0, col: 0, rows: 3, cols: 6 },
    { row: 0, col: 6, rows: 3, cols: 6 },
    { row: 3, col: 0, rows: 3, cols: 6 },
    { row: 3, col: 6, rows: 3, cols: 6 },
  ]);
  for (const [rows, cols] of [[2, 2], [5, 7], [7, 13], [40, 40]]) {
    const covered = new Array<number>(rows * cols).fill(0);
    for (const part of splitGrid({ rows, cols })) {
      assert.ok(part.rows >= 1 && part.rows <= 3 && part.cols >= 1 && part.cols <= 6);
      for (let r = 0; r < part.rows; r++) for (let c = 0; c < part.cols; c++) covered[(part.row + r) * cols + part.col + c]++;
    }
    assert.ok(covered.every((n) => n === 1), `${rows}×${cols}`);
  }
});

test('сшивка возвращает ячейки на свои места, непрочитанные помечает', () => {
  const grid = { rows: 5, cols: 7 };
  const parts = splitGrid(grid);
  const read = parts.map((p) =>
    Array.from({ length: p.rows * p.cols }, (_, i): CardCellRecognition => {
      const number = (p.row + Math.floor(i / p.cols)) * grid.cols + p.col + (i % p.cols);
      return { number, name: null, unsure: false };
    }),
  );
  assert.deepEqual(stitch(grid, parts, read).map((c) => c.number), Array.from({ length: 35 }, (_, i) => i));
  const partial = stitch(grid, parts, [...read.slice(0, -1), []]);
  assert.equal(partial.length, 35);
  const last = parts[parts.length - 1];
  assert.equal(partial.filter((c) => c.number === null && c.unsure).length, last.rows * last.cols);
});

test('неправдоподобные номера помечаются, но не исправляются', () => {
  const cell = (number: number | null, unsure = false): CardCellRecognition => ({ number, name: 'x', unsure });
  const checked = checkCells([cell(111), cell(112), cell(399), cell(400), cell(250), cell(250), cell(null), cell(300, true)]);
  assert.deepEqual(checked.map((c) => c.unsure), [true, false, false, true, true, true, true, true]);
  assert.deepEqual(checked.map((c) => c.number), [111, 112, 399, 400, 250, 250, null, 300]);
});
