import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { checkKey } from '../../src/ai/index.ts';
import { createTransport } from '../../src/ai/transport.ts';
import type { MessageRequest } from '../../src/ai/transport.ts';
import type { AiErrorKind } from '../../src/ai/types.ts';
import { aiError, answer, everything, failure, fakeApi, fastTimers, KEY, silence } from './helpers.ts';

const BODY: MessageRequest = {
  model: 'claude-opus-5-6',
  max_tokens: 10,
  messages: [],
  output_config: { format: { type: 'json_schema', schema: {} } },
};
const create = (signal?: AbortSignal, key = KEY): Promise<unknown> => createTransport(key).createMessage(BODY, { betas: ['b1', 'b2'], signal });

/* ---------- Запрос ---------- */

test('запрос к Messages API: адрес, заголовки, тело', async (t) => {
  const calls = fakeApi(t, () => answer({}));
  await create();
  const [{ url, init, headers, body }] = calls;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.method, 'POST');
  assert.equal(headers.get('x-api-key'), KEY);
  assert.equal(headers.get('anthropic-version'), '2026-10-21');
  assert.equal(headers.get('anthropic-dangerous-direct-browser-access'), 'true');
  assert.equal(headers.get('anthropic-beta'), 'b1,b2');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.equal(init.redirect, 'error', 'ключ не должен уйти по переадресации');
  assert.deepEqual(body, BODY);
});

test('checkKey запрашивает сведения о модели и не запускает её', async (t) => {
  const calls = fakeApi(t, () => Response.json({ type: 'model', id: 'claude-opus-5-6' }));
  await checkKey({ apiKey: ` ${KEY}\n`, model: 'claude-opus-5-6' });
  await checkKey({ apiKey: KEY, model: '' });
  assert.deepEqual(calls.map(({ url, init }) => [init.method, url]), [
    ['GET', 'https://api.anthropic.com/v1/models/claude-opus-5-6'],
    ['GET', 'https://api.anthropic.com/v1/models/claude-opus-5-6'],
  ]);
  assert.equal(calls[0].headers.get('x-api-key'), KEY, 'пробелы по краям обрезаны');
  assert.equal(calls[0].init.body, undefined);
});

/* ---------- Ошибки ---------- */

const REFUSED: [string, AiErrorKind, RegExp, number, () => Response][] = [
  ['400', 'other', /не принял запрос.*bad field/, 1, () => failure(400, 'invalid_request_error', 'bad field')],
  ['401', 'auth', /отклонил ключ/, 1, () => failure(401, 'authentication_error', 'invalid x-api-key')],
  ['401 из-за запрета браузерных запросов', 'other', /Console запрещают/, 1, () =>
    failure(401, 'authentication_error', 'CORS requests are not allowed for this Organization')],
  ['402', 'other', /оплатой/, 1, () => failure(402, 'billing_error', 'credit balance is too low')],
  ['403', 'auth', /нет прав/, 1, () => failure(403, 'permission_error', 'no access')],
  ['404', 'other', /Модель недоступна/, 1, () => failure(404, 'not_found_error', 'model: claude-nope')],
  ['413', 'other', /код 413/, 1, () => failure(413, 'request_too_large')],
  ['429', 'rate-limit', /Слишком много/, 3, () => failure(429, 'rate_limit_error')],
  ['429, исчерпан лимит расходов', 'rate-limit', /лимит расходов/, 1, () =>
    failure(429, 'rate_limit_error', '', { code: 'enforced_spend_limit_reached' })],
  ['500', 'other', /код 500/, 3, () => failure(500, 'api_error', 'Internal server error')],
  ['529', 'overloaded', /перегружен/, 3, () => failure(529, 'overloaded_error', 'Overloaded')],
  ['502 с HTML вместо JSON', 'other', /код 502/, 3, () => new Response('<html>', { status: 502, headers: { 'retry-after': '0' } })],
  ['200 с HTML вместо JSON', 'network', /посторонний сервер/, 1, () => new Response('<html>Вход в сеть</html>')],
];
for (const [name, kind, message, requests, reply] of REFUSED) {
  test(`ошибка ${name} → ${kind}, запросов: ${requests}`, async (t) => {
    const calls = fakeApi(t, reply);
    await assert.rejects(create(), aiError(kind, message));
    assert.equal(calls.length, requests);
  });
}

test('checkKey сообщает о неверном ключе и об отсутствии связи', async (t) => {
  fastTimers(t);
  const replies = [() => failure(401, 'authentication_error', 'invalid x-api-key')];
  fakeApi(t, () => {
    const reply = replies.shift();
    if (reply) return reply();
    throw new TypeError('fetch failed');
  });
  await assert.rejects(checkKey({ apiKey: KEY, model: '' }), aiError('auth'));
  await assert.rejects(checkKey({ apiKey: KEY, model: '' }), aiError('network', /VPN/));
});

/* ---------- Повторы ---------- */

test('временный сбой не виден: запрос повторяется и проходит', async (t) => {
  const calls = fakeApi(t, (_, i) => (i < 2 ? failure(529, 'overloaded_error') : answer({ ok: true })));
  await create();
  assert.equal(calls.length, 3);
});

test('паузы между повторами растут, retry-after важнее', async (t) => {
  const pauses = fastTimers(t);
  fakeApi(t, () => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(create(), aiError('network'));
  assert.equal(pauses.length, 2);
  assert.ok(pauses[0] >= 375 && pauses[0] <= 500 && pauses[1] >= 750 && pauses[1] <= 1000, String(pauses));

  pauses.length = 0;
  fakeApi(t, () => failure(429, 'rate_limit_error', '', { headers: { 'retry-after': '7' } }));
  await assert.rejects(create(), aiError('rate-limit'));
  assert.deepEqual(pauses, [7000, 7000]);
});

test('сервер решает, повторять ли; долгое ожидание сразу становится ошибкой', async (t) => {
  let calls = fakeApi(t, () => failure(529, 'overloaded_error', '', { headers: { 'x-should-retry': 'false' } }));
  await assert.rejects(create(), aiError('overloaded'));
  assert.equal(calls.length, 1);

  calls = fakeApi(t, () => failure(400, 'invalid_request_error', '', { headers: { 'x-should-retry': 'true' } }));
  await assert.rejects(create(), aiError('other'));
  assert.equal(calls.length, 3);

  calls = fakeApi(t, () => failure(429, 'rate_limit_error', '', { headers: { 'retry-after': '3600' } }));
  await assert.rejects(create(), aiError('rate-limit'));
  assert.equal(calls.length, 1);
});

test('молчащий сервер: ошибка связи по истечении предела, без повтора', async (t) => {
  fastTimers(t, { expireRequests: true });
  const calls = fakeApi(t, silence);
  await assert.rejects(create(), aiError('network', /три минуты/));
  assert.equal(calls.length, 1);
});

/* ---------- Отмена ---------- */

test('отмена до запроса, во время запроса и во время паузы', async (t) => {
  let calls = fakeApi(t, silence);
  await assert.rejects(create(AbortSignal.abort()), aiError('aborted'));
  assert.equal(calls.length, 0);

  const during = new AbortController();
  const waiting = create(during.signal);
  during.abort();
  await assert.rejects(waiting, aiError('aborted'));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal?.aborted, 'сам запрос тоже прерван');

  const paused = new AbortController();
  calls = fakeApi(t, () => {
    setTimeout(() => paused.abort(), 5);
    return failure(529, 'overloaded_error', '', { headers: { 'retry-after': '20' } });
  });
  await assert.rejects(create(paused.signal), aiError('aborted'));
  assert.equal(calls.length, 1);
});

/* ---------- Ключ ---------- */

test('без ключа запрос не отправляется', async (t) => {
  const calls = fakeApi(t, () => answer({}));
  for (const key of ['', '  \n']) await assert.rejects(checkKey({ apiKey: key, model: '' }), aiError('no-key'));
  assert.equal(calls.length, 0);
});

test('ключ с посторонним символом отсекается до fetch: иначе его текст попал бы в ошибку', async (t) => {
  // Так ведёт себя настоящий fetch.
  assert.throws(() => new Headers({ 'x-api-key': `${KEY}\u2026` }));
  const calls = fakeApi(t, () => answer({}));
  for (const tail of ['\u2026', '\nabc', ' abc', 'ж']) {
    await assert.rejects(checkKey({ apiKey: KEY + tail, model: '' }), aiError('auth', /посторонние символы/));
  }
  assert.equal(calls.length, 0);
});

test('ключ не попадает в ошибки, даже если его вернул сервер или fetch', async (t) => {
  fastTimers(t);
  const leaks: (() => Response)[] = [
    () => failure(400, 'invalid_request_error', `bad header x-api-key: ${KEY}`),
    () => failure(403, 'permission_error', `key ${KEY} is restricted, other key sk-ant-api03-other_1`),
    () => failure(500, 'api_error', KEY.repeat(20)),
    () => {
      throw new TypeError(`Failed: ${KEY}`, { cause: new Error(`socket ${KEY}`) });
    },
  ];
  for (const leak of leaks) await checkSilent(t, leak);
});

async function checkSilent(t: TestContext, reply: () => Response): Promise<void> {
  fakeApi(t, reply);
  const error = await create().then(() => null, (e: unknown) => e);
  assert.ok(error instanceof Error);
  assert.ok(everything(error).includes('[ключ]'), 'проверка не пустая: ключ в сообщении был');
  assert.doesNotMatch(everything(error), /Secret_Value|sk-ant-/);
}

test('модуль ничего не пишет в консоль', async (t) => {
  const methods = ['log', 'info', 'warn', 'error', 'debug'].map((name) => t.mock.method(console, name, () => undefined));
  fakeApi(t, () => failure(401, 'authentication_error', KEY));
  await assert.rejects(create(), aiError('auth'));
  assert.equal(methods.reduce((sum, method) => sum + method.mock.callCount(), 0), 0);
});
