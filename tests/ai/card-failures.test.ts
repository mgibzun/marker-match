/** Чтение карточки, когда что-то идёт не так: сбои отдельных фрагментов, отмена, ошибки модели. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeCard } from '../../src/ai/index.ts';
import { drawCard, FIRST, honest, isPart, numbers, seePart } from './card-scene.ts';
import type { Cell } from './card-scene.ts';
import { aiError, answer, eyes, failure, fakeApi, silence } from './helpers.ts';

/** Карточка 2×7 читается двумя фрагментами: 2×4 и 2×3. */
const SMALL = drawCard([560, 200], { x: 60, y: 60 }, 0, 72, 2, 7);
const COUNT = 14;
/** Верхний левый фрагмент — тот, где есть самый первый номер. */
const isFirstPart = (cells: { number: number }[]): boolean => cells.some((c) => c.number === FIRST);

test('один фрагмент не прочитан: его ячейки пустые и неуверенные, остальные на месте', async (t) => {
  const failures: [number, (cells: Cell[]) => Response][] = [
    [3, () => answer('', { stop_reason: 'refusal' })],
    // Негодный ответ запрашивается повторно, отсюда лишний запрос.
    [4, (cells) => answer({ cells: cells.slice(0, 3) })],
    [4, (cells) => answer({ cells: [...cells, cells[0]] })],
    [4, (cells) => answer({ cells: cells.map((c) => ({ ...c, col: c.col + 1 })) })],
    [4, (cells) => answer({ cells: cells.map((c) => ({ ...c, number: String(c.number) })) })],
  ];
  for (const [requests, broken] of failures) {
    const view = eyes();
    const reply = honest(view, SMALL.grid);
    const calls = fakeApi(t, (call) => {
      if (!isPart(call)) return reply(call);
      const cells = seePart(view.look(call), 2);
      return isFirstPart(cells) ? broken(cells) : reply(call);
    });
    const { cells } = await recognizeCard(SMALL.photo, view.context);
    assert.equal(calls.length, requests);
    cells.forEach((cell, i) => {
      const lost = i % 7 < 4;
      assert.deepEqual([cell.number, cell.unsure], lost ? [null, true] : [FIRST + i, false], `ячейка ${i}`);
    });
  }
});

test('пропущена одна ячейка: повторного запроса нет, она остаётся пустой', async (t) => {
  const view = eyes();
  const calls = fakeApi(t, honest(view, SMALL.grid, (cells) => cells.filter((c) => c.number !== FIRST + 10)));
  const { cells } = await recognizeCard(SMALL.photo, view.context);
  assert.equal(calls.length, 3);
  assert.deepEqual(cells.filter((c) => c.unsure), [{ number: null, name: null, unsure: true }]);
  assert.equal(cells[10].number, null);
});

test('ни один фрагмент не прочитан: ошибка', async (t) => {
  const view = eyes();
  const reply = honest(view, SMALL.grid);
  fakeApi(t, (call) => (isPart(call) ? answer('', { stop_reason: 'refusal' }) : reply(call)));
  await assert.rejects(recognizeCard(SMALL.photo, view.context), aiError('refusal'));
});

test('ключ отозван посреди чтения: остальные запросы прерываются, видна настоящая причина', async (t) => {
  const view = eyes();
  const reply = honest(view, SMALL.grid);
  const calls = fakeApi(t, (call, i) => {
    if (!isPart(call)) return reply(call);
    return i === 2 ? failure(401, 'authentication_error') : silence(call);
  });
  await assert.rejects(recognizeCard(SMALL.photo, view.context), aiError('auth'));
  assert.ok(calls.filter((_, i) => i !== 0 && i !== 2).every(({ init }) => init.signal?.aborted));
});

test('отмена во время чтения фрагментов прерывает все запросы', async (t) => {
  const controller = new AbortController();
  const view = eyes({}, controller.signal);
  const reply = honest(view, SMALL.grid);
  const calls = fakeApi(t, (call, i) => {
    if (i === 2) setTimeout(() => controller.abort(), 0);
    return isPart(call) ? silence(call) : reply(call);
  });
  await assert.rejects(recognizeCard(SMALL.photo, view.context), aiError('aborted'));
  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).every(({ init }) => init.signal?.aborted));
});

test('повтор номера в разных фрагментах помечается у обеих ячеек', async (t) => {
  const view = eyes();
  fakeApi(t, honest(view, SMALL.grid, (cells) => cells.map((c) => (c.number === FIRST + COUNT - 1 ? { ...c, number: FIRST } : c))));
  const { cells } = await recognizeCard(SMALL.photo, view.context);
  assert.deepEqual(cells.flatMap((c, i) => (c.unsure ? [i] : [])), [0, COUNT - 1]);
});

test('одновременно идёт не больше четырёх запросов', async (t) => {
  const { photo, grid } = drawCard([1080, 330], { x: 60, y: 60 }, 0, 80, 4, 13);
  const view = eyes();
  const reply = honest(view, grid);
  let [active, most] = [0, 0];
  const calls = fakeApi(t, async (call) => {
    most = Math.max(most, ++active);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    active--;
    return reply(call);
  });
  const { cells } = await recognizeCard(photo, view.context);
  assert.equal(calls.length, 1 + 6);
  assert.equal(most, 4);
  assert.deepEqual(cells.map((c) => c.number), numbers(52));
});
