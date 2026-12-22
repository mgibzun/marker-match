/**
 * Работа без интернета и обновления сайта.
 * Новая версия скачивается в фоне целиком. Если человек ничем не занят, включаем её сразу,
 * иначе предлагаем обновиться. При следующем запуске она включается в любом случае.
 */
import { hasSheets, toast } from '../ui/sheet.ts';
import { isIdle } from './router.ts';

const VERSION = document.querySelector<HTMLMetaElement>('meta[name="app-version"]')?.content ?? 'dev';
const CHECK_EVERY = 60 * 60 * 1000;

export const appVersion = VERSION;

export async function startUpdates(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  if (VERSION === 'dev') {
    // На том же адресе могли смотреть собранный сайт: убираем его сервис-воркер, иначе видна старая версия.
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
    return;
  }
  const hadController = navigator.serviceWorker.controller !== null;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Самая первая установка: страница уже свежая, перезагружать незачем.
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });

  const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
  const activate = (): void => registration.waiting?.postMessage('activate');
  if (registration.waiting && hadController) activate();

  registration.addEventListener('updatefound', () => {
    const fresh = registration.installing;
    fresh?.addEventListener('statechange', () => {
      if (fresh.state !== 'installed' || !navigator.serviceWorker.controller) return;
      if (isIdle() && !hasSheets()) activate();
      else toast('Есть новая версия приложения', { label: 'Обновить', run: activate, keep: true });
    });
  });

  // Приложение на домашнем экране может не перезапускаться неделями.
  let checked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || Date.now() - checked < CHECK_EVERY) return;
    checked = Date.now();
    registration.update().catch(() => undefined);
  });
}
