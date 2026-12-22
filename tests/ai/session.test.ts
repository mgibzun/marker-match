/** Общее для обоих распознаваний: тело запроса, причины остановки, расход, отмена. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeCard, recognizeLegend } from '../../src/ai/index.ts';
import { UsageMeter } from '../../src/ai/models.ts';
import type { AiErrorKind } from '../../src/ai/types.ts';
import { aiError, answer, blank, eyes, failure, fakeApi, promptOf, silence } from './helpers.ts';

const PHOTO = blank(1200, 600);
const STRIP = {
  first_square: { x: 100, y: 100 },
  last_square: { x: 700, y: 100 },
  square_size: 90,
  symbols: [...'1234567'],
  fully_visible: true,
};
const GOOD = { strips: [STRIP] };
const text = (value: string): object => ({ type: 'text', text: value });

test('тело запроса: картинка перед вопросом, схема, глубина рассуждений, запасная модель', async (t) => {
  const calls = fakeApi(t, () => answer(GOOD));
  await recognizeLegend(PHOTO, eyes().context);
  const [{ body, headers }] = calls;
  assert.deepEqual(Object.keys(body).sort(), ['fallbacks', 'max_tokens', 'messages', 'model', 'output_config']);
  assert.equal(body.model, 'claude-opus-5-6');
  assert.equal(body.output_config.effort, 'medium');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.fallbacks, 'default');
  assert.equal(headers.get('anthropic-beta'), 'server-side-fallback-2026-07-01');
  assert.deepEqual(body.messages[0].content[0], {
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: '0' },
    transformations: { oversized_image: 'error' },
  });
  assert.match(promptOf(calls[0]), /1200x600 pixels/);
});

test('схемы закрыты: у каждого объекта все поля обязательны, лишние запрещены', async (t) => {
  const corners = { top_left: { x: 100, y: 100 }, top_right: { x: 900, y: 100 }, bottom_right: { x: 900, y: 500 }, bottom_left: { x: 100, y: 500 } };
  const cells = [1, 2].flatMap((row) => [1, 2].map((col) => ({ row, col, number: 110 + row * 2 + col, name: 'x', unsure: false })));
  const calls = fakeApi(t, (call) => {
    const schema = JSON.stringify(call.body.output_config.format.schema);
    if (schema.includes('strips')) return answer(GOOD);
    return answer(schema.includes('top_left') ? { cards: [{ ...corners, rows: 2, cols: 2, fully_visible: true }] } : { cells });
  });
  await recognizeLegend(PHOTO, eyes().context);
  await recognizeCard(PHOTO, eyes().context);
  assert.equal(calls.length, 3);
  const check = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    const { type, properties, required, additionalProperties } = node as Record<string, unknown>;
    if (type === 'object') {
      assert.deepEqual(required, Object.keys(properties as object));
      assert.equal(additionalProperties, false);
    }
    Object.values(node).forEach(check);
  };
  for (const { body } of calls) check(body.output_config.format.schema);
});

test('модель из настроек; параметры, которых она не знает, не отправляются', async (t) => {
  const calls = fakeApi(t, () => answer(GOOD));
  for (const model of ['claude-haiku-4-5', 'claude-opus-4-8', 'claude-new-9']) await recognizeLegend(PHOTO, eyes({ model }).context);
  assert.deepEqual(calls.map(({ body }) => [body.model, body.output_config.effort, body.fallbacks]), [
    ['claude-haiku-4-5', undefined, undefined],
    ['claude-opus-4-8', 'medium', undefined],
    ['claude-new-9', 'medium', undefined],
  ]);
  assert.ok(calls.every(({ headers }) => !headers.has('anthropic-beta')));
});

const STOPS: [string, AiErrorKind, RegExp, number, object][] = [
  ['refusal', 'refusal', /категория cyber/, 1, { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }],
  ['refusal без подробностей', 'refusal', /отказалась/, 1, { stop_reason: 'refusal', stop_details: null, content: [text('{"strips":[')] }],
  ['max_tokens', 'bad-output', /предел длины/, 1, { stop_reason: 'max_tokens', content: [text('{"strips":[')] }],
  ['schema_enforcement_failed', 'bad-output', /не соответствует схеме/, 2, { stop_reason: 'schema_enforcement_failed' }],
  ['model_context_window_exceeded', 'bad-output', /model_context_window_exceeded/, 1, { stop_reason: 'model_context_window_exceeded' }],
  ['нет stop_reason', 'bad-output', /не указана/, 1, { stop_reason: null }],
  ['end_turn с обрывком JSON', 'bad-output', /не разбирается/, 2, { content: [text('{"strips":[')] }],
  ['end_turn без текста', 'bad-output', /пустой ответ/, 2, { content: [] }],
  ['end_turn без content', 'bad-output', /пустой ответ/, 2, { content: undefined }],
  ['end_turn с чужим JSON', 'bad-output', /не список/, 2, { content: [text('{}')] }],
  ['end_turn с null', 'bad-output', /не объект/, 2, { content: [text('null')] }],
];
for (const [name, kind, message, requests, extra] of STOPS) {
  test(`остановка ${name} → ${kind}, запросов: ${requests}`, async (t) => {
    const calls = fakeApi(t, () => answer(GOOD, extra));
    await assert.rejects(recognizeLegend(PHOTO, eyes().context), aiError(kind, message));
    assert.equal(calls.length, requests);
  });
}

test('вторая попытка удалась: результат есть, расход посчитан по обеим', async (t) => {
  fakeApi(t, (_, i) => (i ? answer(GOOD) : answer(GOOD, { stop_reason: 'schema_enforcement_failed' })));
  const { usage } = await recognizeLegend(PHOTO, eyes().context);
  assert.deepEqual(usage, { model: 'claude-opus-5-6', requests: 2, inputTokens: 2000, outputTokens: 200, costUsd: 0.012 });
});

test('ответила запасная модель: читается последний текстовый блок, цена считается по каждой', async (t) => {
  fakeApi(t, () =>
    answer(GOOD, {
      model: 'claude-opus-5',
      content: [
        { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-5' } },
        text('черновик'),
        text(JSON.stringify(GOOD)),
      ],
      usage: {
        input_tokens: 1000,
        output_tokens: 200,
        iterations: [
          { type: 'message', model: 'claude-opus-5-6', input_tokens: 1000, output_tokens: 10 },
          { type: 'fallback_message', model: 'claude-opus-5', input_tokens: 1000, output_tokens: 200 },
        ],
      },
    }),
  );
  const { usage, symbols } = await recognizeLegend(PHOTO, eyes().context);
  assert.equal(symbols.length, 7);
  assert.deepEqual([usage.requests, usage.inputTokens, usage.outputTokens], [1, 2000, 210]);
  // 1000×4 + 10×20 + 1000×5 + 200×25 долларов на миллион.
  assert.ok(Math.abs(usage.costUsd! - 0.0142) < 1e-9);
});

test('стоимость: имя с датой выпуска узнаётся, у незнакомой модели — null', () => {
  const cost = (model: string): number | null => {
    const meter = new UsageMeter(model);
    meter.add({ model, usage: { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: null } });
    return meter.total().costUsd;
  };
  assert.equal(cost('claude-opus-5-6'), 24);
  assert.equal(cost('claude-haiku-4-5-20251001'), 6);
  assert.equal(cost('claude-new-9'), null);
  assert.equal(cost('constructor'), null);

  const meter = new UsageMeter('claude-opus-5-6');
  meter.add({ model: 'claude-new-9', usage: { input_tokens: 10, output_tokens: 5 } });
  meter.add({ model: 'claude-opus-5-6', usage: { input_tokens: 10, output_tokens: 5 } });
  assert.deepEqual(meter.total(), { model: 'claude-opus-5-6', requests: 2, inputTokens: 20, outputTokens: 10, costUsd: null });
});

test('отмена во время запроса и во время подготовки картинки', async (t) => {
  const calls = fakeApi(t, silence);
  for (const recognize of [recognizeLegend, recognizeCard]) {
    const controller = new AbortController();
    const running = recognize(PHOTO, eyes({}, controller.signal).context);
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(running, aiError('aborted'));
  }
  assert.equal(calls.length, 2);

  const controller = new AbortController();
  const { context } = eyes({}, controller.signal);
  const encodeJpeg = async (): Promise<string> => {
    controller.abort();
    return '';
  };
  await assert.rejects(recognizeLegend(PHOTO, { ...context, encodeJpeg }), aiError('aborted'));
  assert.equal(calls.length, 2, 'после отмены запрос не отправлен');
});

test('ошибки API и кодировщика доходят до вызывающего кода как AiError', async (t) => {
  const { context } = eyes();
  fakeApi(t, () => failure(401, 'authentication_error'));
  await assert.rejects(recognizeCard(PHOTO, context), aiError('auth'));
  await assert.rejects(recognizeLegend(PHOTO, eyes({ apiKey: ' ' }).context), aiError('no-key'));
  const encodeJpeg = async (): Promise<string> => {
    throw new Error('мало памяти');
  };
  await assert.rejects(recognizeLegend(PHOTO, { ...context, encodeJpeg }), aiError('other', /подготовить фото/));
});
