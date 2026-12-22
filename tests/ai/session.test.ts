/** Общее для обоих распознаваний: тело запроса, причины остановки, расход, отмена. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeCard, recognizeLegend } from '../../src/ai/index.ts';
import { UsageMeter } from '../../src/ai/models.ts';
import type { AiContext, AiErrorKind } from '../../src/ai/types.ts';
import { AiError } from '../../src/ai/types.ts';
import { aiError, answer, blank, everything, eyes, failure, fakeApi, fastTimers, KEY, promptOf, silence } from './helpers.ts';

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

/* ---------- Расход в ошибке ---------- */

/** Полоска с шагом 30 пикселей: понадобится второй запрос по увеличенному фрагменту. */
const SMALL = { strips: [{ ...STRIP, last_square: { x: 280, y: 100 }, square_size: 27 }] };

async function failed(context: AiContext, recognize: typeof recognizeLegend | typeof recognizeCard = recognizeLegend): Promise<AiError> {
  const error = await recognize(PHOTO, context).then(() => null, (e: unknown) => e);
  assert.ok(error instanceof AiError);
  assert.ok(!everything(error).includes(KEY));
  return error;
}

test('ошибка несёт расход на все запросы, на которые пришёл ответ', async (t) => {
  fastTimers(t);
  const once = { model: 'claude-opus-5-6', requests: 1, inputTokens: 1000, outputTokens: 100, costUsd: 0.006 };
  const twice = { model: 'claude-opus-5-6', requests: 2, inputTokens: 2000, outputTokens: 200, costUsd: 0.012 };
  const cases: [AiErrorKind, object, () => Response][] = [
    ['not-found', once, () => answer({ strips: [] })],
    ['refusal', once, () => answer('', { stop_reason: 'refusal' })],
    ['bad-output', once, () => answer('', { stop_reason: 'max_tokens' })],
    ['bad-output', twice, () => answer({})],
  ];
  for (const [kind, usage, reply] of cases) {
    fakeApi(t, reply);
    const error = await failed(eyes().context);
    assert.deepEqual([error.kind, error.usage], [kind, usage]);
  }

  // Первый запрос удался, второй нет: первый всё равно оплачен.
  const second: [AiErrorKind, () => Response][] = [
    ['auth', () => failure(401, 'authentication_error')],
    ['overloaded', () => failure(529, 'overloaded_error')],
    ['network', () => {
      throw new TypeError('fetch failed');
    }],
  ];
  for (const [kind, reply] of second) {
    fakeApi(t, (_, i) => (i ? reply() : answer(SMALL)));
    const error = await failed(eyes().context);
    assert.deepEqual([error.kind, error.usage], [kind, once]);
    if (kind === 'network') assert.match(String(error.cause), /fetch failed/, 'причина не потерялась');
  }
});

test('расход в ошибке — null, пока ни на один запрос не пришёл ответ', async (t) => {
  fastTimers(t);
  fakeApi(t, () => failure(429, 'rate_limit_error'));
  assert.equal((await failed(eyes().context)).usage, null);
  assert.equal((await failed(eyes({ apiKey: '' }).context)).usage, null);
  assert.equal((await failed(eyes({}, AbortSignal.abort()).context)).usage, null);
});

test('отмена на втором запросе: расход на первый известен', async (t) => {
  const controller = new AbortController();
  fakeApi(t, (call, i) => {
    if (!i) return answer(SMALL);
    setTimeout(() => controller.abort(), 0);
    return silence(call);
  });
  const error = await failed(eyes({}, controller.signal).context);
  assert.deepEqual([error.kind, error.usage?.requests], ['aborted', 1]);
});

test('карточка: в расход входят и обзор, и фрагменты, прочитанные до ошибки', async (t) => {
  const corners = { top_left: { x: 100, y: 100 }, top_right: { x: 1100, y: 100 }, bottom_right: { x: 1100, y: 300 }, bottom_left: { x: 100, y: 300 } };
  const cells = (cols: number): object[] =>
    [1, 2].flatMap((row) => Array.from({ length: cols }, (_, c) => ({ row, col: c + 1, number: 112, name: null, unsure: false })));
  // Сетка 2×7 читается двумя фрагментами. Первый прочитан, на втором ключ отклонён.
  const calls = fakeApi(t, async (_, i) => {
    if (i === 0) return answer({ cards: [{ ...corners, rows: 2, cols: 7, fully_visible: true }] });
    if (i === 1) return answer({ cells: cells(4) });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    return failure(401, 'authentication_error');
  });
  const error = await failed(eyes().context, recognizeCard);
  assert.equal(calls.length, 3);
  assert.deepEqual([error.kind, error.usage?.requests, error.usage?.inputTokens], ['auth', 2, 2000]);
});
