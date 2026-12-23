/**
 * Сервис-воркер: приложение открывается без интернета.
 * Версию и список файлов подставляет scripts/build.mjs. При разработке не используется.
 *
 * Все файлы одной версии лежат в одном кэше и отдаются только из него: старый и новый код не смешиваются.
 * Новая версия скачивается целиком в фоне и ждёт команды 'activate' от страницы (src/app/update.ts).
 */
const VERSION = '__VERSION__';
const FILES = ['__FILES__'];
const PREFIX = 'marker-match-';
const CACHE = PREFIX + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        FILES.map(async (file) => {
          // ?v= и reload: мимо кэшей браузера и хостинга, иначе в новую версию попадёт старый файл.
          const response = await fetch(`./${file}?v=${VERSION}`, { cache: 'reload' });
          if (!response.ok) throw new Error(`${file}: ${response.status}`);
          // Ответ после переадресации браузер не примет для открытия страницы, поэтому кладём копию.
          await cache.put(`./${file}`, new Response(await response.blob(), { headers: response.headers }));
        }),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Чужие адреса, в том числе api.anthropic.com, идут мимо сервис-воркера и не кэшируются.
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      let key = request;
      if (request.mode === 'navigate') {
        // Справка — отдельная страница, любой другой адрес открывает приложение.
        const path = request.url.slice(self.registration.scope.length).replace(/[?#].*$/, '');
        // Без черты в конце стили и картинки справки искались бы не в той папке.
        if (path === 'guide') return Response.redirect('./guide/');
        key = path.startsWith('guide/') ? './guide/index.html' : './index.html';
      }
      return (await cache.match(key, { ignoreSearch: true })) ?? fetch(request);
    })(),
  );
});
