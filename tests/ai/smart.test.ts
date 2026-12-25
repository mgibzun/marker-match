import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { chooseMarkers } from '../../src/ai/index.ts';
import type { AiError, AiErrorKind, SmartMatchCandidate, SmartMatchItem, SmartMatchRequest } from '../../src/ai/index.ts';
import type { Rgb } from '../../src/core/types.ts';
import { aiError, answer, blank, eyes, failure, fakeApi, fastTimers, silence } from './helpers.ts';
import type { Call } from './helpers.ts';

const candidate = (markerNumber: number, rgb: Rgb = [90, 80, 80], deltaE = 5): SmartMatchCandidate => ({ markerNumber, name: `Name ${markerNumber}`, rgb, deltaE });
const item = (symbol: string, numbers: number[], extra: Partial<SmartMatchItem> = {}): SmartMatchItem => ({
  symbol,
  rgb: [76, 65, 71],
  share: 0.25,
  candidates: numbers.map((n) => candidate(n)),
  current: numbers[0],
  locked: null,
  ...extra,
});
const request = (items: SmartMatchItem[], extra: Partial<SmartMatchRequest> = {}): SmartMatchRequest => ({
  picture: blank(300, 400),
  currentPreview: blank(300, 400),
  items,
  unique: true,
  ...extra,
});

const ITEMS = [item('1', [146, 348, 152]), item('2', [127, 117, 348]), item('a', [200, 201])];
const pick = (symbol: string, marker: number, reason = 'Волосы остаются тёмными.'): object => ({ symbol, paints: 'hair', marker, reason });
const GOOD = { mismatches: ['hair: black in the reference, brown now'], picks: [pick('1', 348), pick('2', 117), pick('a', 200)], note: 'Золото будет чуть ярче.' };

const textOf = ({ body }: Call): string => body.messages[0].content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
const imagesOf = ({ body }: Call): number => body.messages[0].content.filter((block) => block.type === 'image').length;

/* ---------- Успех ---------- */

test('ответ разобран: порядок значков из запроса, причина только у изменённых', async (t) => {
  const calls = fakeApi(t, () => answer({ ...GOOD, picks: [...GOOD.picks].reverse() }));
  const result = await chooseMarkers(request(ITEMS), eyes().context);
  assert.deepEqual(result.picks, [
    { symbol: '1', markerNumber: 348, reason: 'Волосы остаются тёмными.' },
    { symbol: '2', markerNumber: 117, reason: 'Волосы остаются тёмными.' },
    { symbol: 'a', markerNumber: 200, reason: '' },
  ]);
  assert.equal(result.note, 'Золото будет чуть ярче.');
  assert.equal(result.usage.requests, 1);
  assert.equal(calls.length, 1);
});

test('пустой комментарий — null; смена маркера без объяснения не губит ответ', async (t) => {
  for (const note of [null, '  ']) {
    fakeApi(t, () => answer({ picks: [pick('1', 348, ' '), pick('2', 127), pick('a', 200)], note }));
    const result = await chooseMarkers(request(ITEMS), eyes().context);
    assert.equal(result.note, null);
    assert.match(result.picks[0].reason, /[а-я]/i);
  }
});

test('в вопросе есть картинки, цвета, площади, кандидаты и отметка нынешнего маркера', async (t) => {
  const calls = fakeApi(t, () => answer(GOOD));
  const view = eyes();
  await chooseMarkers(request(ITEMS, { currentPreview: blank(150, 200) }), view.context);
  assert.deepEqual(view.images.map((image) => image.width), [300, 150], 'сначала образец, потом превью');
  const text = textOf(calls[0]);
  assert.match(text, /1: #4c4147 L\d+ C\d+ h\d+, 25% of the picture\. Choose from:\n {2}146 "Name 146" #5a5050 L\d+ C\d+ h\d+, difference 5 <- chosen now\n {2}348/);
  assert.doesNotMatch(text, /200 .*\n.*146 .*chosen now/);
  assert.match(text, /no number may appear twice/);
  assert.match(text, /printed reference:[\s\S]*painted with the markers chosen now/);
});

test('большая картинка уменьшается до пределов модели', async (t) => {
  fakeApi(t, () => answer(GOOD));
  const view = eyes();
  await chooseMarkers(request(ITEMS, { picture: blank(3000, 2000) }), view.context);
  assert.ok(view.images[0].width <= 2576);
});

/* ---------- Закреплённые и повторы ---------- */

test('закреплённый маркер: остаётся, даже если его нет среди кандидатов, и другим не предлагается', async (t) => {
  const items = [item('1', [146, 348]), item('2', [127, 146], { locked: 146 }), item('3', [500], { locked: 999, current: 999 })];
  const calls = fakeApi(t, () => answer({ picks: [pick('1', 348), pick('2', 146), pick('3', 999)], note: null }));
  const { picks } = await chooseMarkers(request(items), eyes().context);
  assert.deepEqual(picks.map((p) => [p.markerNumber, p.reason !== '']), [[348, true], [146, false], [999, false]]);
  const text = textOf(calls[0]);
  assert.match(text, /2: .*FIXED by the painter: 146/);
  assert.doesNotMatch(text, / {2}146 "/, 'занятый маркер не в списке');
});

test('повтор маркера: при unique — ошибка, без unique — обычный ответ', async (t) => {
  const reply = { picks: [pick('1', 348), pick('2', 348), pick('a', 200)], note: null };
  fakeApi(t, () => answer(reply));
  await assert.rejects(chooseMarkers(request(ITEMS), eyes().context), aiError('bad-output', /маркер 348 выбран и для 1, и для 2/));
  const { picks } = await chooseMarkers(request(ITEMS, { unique: false }), eyes().context);
  assert.deepEqual(picks.map((p) => p.markerNumber), [348, 348, 200]);
});

test('одинаковые и нечитаемые значки различаются по номеру строки', async (t) => {
  const items = [item('?', [1, 2]), item('b', [3]), item('?', [4, 5])];
  const calls = fakeApi(t, () => answer({ picks: [pick('?#1', 2), pick('b', 3), pick('?#3', 4)], note: null }));
  const { picks } = await chooseMarkers(request(items), eyes().context);
  assert.deepEqual(picks.map((p) => [p.symbol, p.markerNumber]), [['?', 2], ['b', 3], ['?', 4]]);
  assert.match(textOf(calls[0]), /\?#3: /);
});

test('выбирать не из чего: ошибка до запроса', async (t) => {
  const calls = fakeApi(t, () => answer(GOOD));
  await assert.rejects(chooseMarkers(request([item('1', [])]), eyes().context), aiError('other', /значка 1/));
  assert.equal(calls.length, 0);
});

/* ---------- Негодный ответ ---------- */

const [ONE, TWO, THREE] = GOOD.picks;
const LOCKED = [ITEMS[0], item('2', [127, 117], { locked: 127 }), ITEMS[2]];
const BAD: [string, unknown, RegExp, SmartMatchItem[]?][] = [
  ['маркер не из кандидатов', { picks: [pick('1', 324), TWO, THREE], note: null }, /значок 1: маркера 324 нет среди его кандидатов/],
  ['маркер из списка другого значка', { picks: [pick('1', 200), TWO, THREE], note: null }, /значок 1: маркера 200 нет/],
  ['закреплённый изменён', GOOD, /значок 2: закреплён маркер 127, а не 117/, LOCKED],
  ['значок пропущен', { picks: [ONE, TWO], note: null }, /для значка a нет маркера/],
  ['значок лишний', { picks: [ONE, TWO, THREE, pick('z', 200)], note: null }, /значка «z» нет в списке/],
  ['значок дважды', { picks: [ONE, ONE, TWO, THREE], note: null }, /значок 1 встретился дважды/],
  ['номер строкой', { picks: [{ ...ONE, marker: '348' }, TWO, THREE], note: null }, /marker: не число/],
  ['нет списка', { note: null }, /picks: не список/],
  ['комментарий не строка', { ...GOOD, note: 5 }, /note: не строка/],
];
for (const [name, reply, reason, items = ITEMS] of BAD) {
  test(`${name}: одна повторная попытка с объяснением, затем bad-output`, async (t) => {
    const calls = fakeApi(t, () => answer(reply));
    await assert.rejects(chooseMarkers(request(items), eyes().context), aiError('bad-output', reason));
    assert.equal(calls.length, 2);
    assert.match(textOf(calls[1]), reason, 'модель узнала, что было не так');
    assert.equal(imagesOf(calls[1]), imagesOf(calls[0]));
  });
}

test('все ошибки ответа названы сразу; исправленный ответ принимается', async (t) => {
  const calls = fakeApi(t, (_, i) => (i ? answer(GOOD) : answer({ picks: [pick('1', 1), pick('2', 2)], note: null })));
  const { picks, usage } = await chooseMarkers(request(ITEMS), eyes().context);
  assert.deepEqual(picks.map((p) => p.markerNumber), [348, 117, 200]);
  assert.equal(usage.requests, 2);
  for (const part of [/значок 1: маркера 1 нет/, /значок 2: маркера 2 нет/, /для значка a нет/]) assert.match(textOf(calls[1]), part);
});

/* ---------- Прочие ошибки ---------- */

const FAILURES: [AiErrorKind, () => Response][] = [
  ['auth', () => failure(401, 'authentication_error')],
  ['rate-limit', () => failure(429, 'rate_limit_error')],
  ['overloaded', () => failure(529, 'overloaded_error')],
  ['other', () => failure(400, 'invalid_request_error', 'bad')],
  ['refusal', () => answer('', { stop_reason: 'refusal' })],
  ['bad-output', () => answer('', { stop_reason: 'max_tokens' })],
  ['bad-output', () => answer(GOOD, { stop_reason: 'schema_enforcement_failed' })],
  ['network', () => {
    throw new TypeError('fetch failed');
  }],
];
for (const [i, [kind, reply]] of FAILURES.entries()) {
  test(`ошибка API ${i + 1} → ${kind}`, async (t: TestContext) => {
    fastTimers(t);
    fakeApi(t, reply);
    await assert.rejects(chooseMarkers(request(ITEMS), eyes().context), aiError(kind));
  });
}

test('без ключа, отмена и расход в ошибке', async (t) => {
  const calls = fakeApi(t, silence);
  await assert.rejects(chooseMarkers(request(ITEMS), eyes({ apiKey: '' }).context), aiError('no-key'));
  assert.equal(calls.length, 0);
  const controller = new AbortController();
  const running = chooseMarkers(request(ITEMS), eyes({}, controller.signal).context);
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(running, aiError('aborted'));

  fakeApi(t, () => answer({ picks: [], note: null }));
  const error = await chooseMarkers(request(ITEMS), eyes().context).then(() => null, (e: AiError) => e);
  assert.deepEqual([error?.kind, error?.usage?.requests], ['bad-output', 2]);
});
