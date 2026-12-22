/** Точка входа: таблица экранов и запуск. */
import { startRouter } from './app/router.ts';
import { startUpdates } from './app/update.ts';
import { bookScreen, libraryScreen, pageScreen } from './features/library/library.ts';
import { cardScreen, numbersScreen, shootScreen, zonesScreen } from './features/markers/calibrate.ts';
import { dropperScreen } from './features/markers/dropper.ts';
import { markersScreen } from './features/markers/markers.ts';
import { checkScreen } from './features/match/check.ts';
import { draftScreen } from './features/match/result.ts';
import { matchScreen } from './features/match/start.ts';
import { settingsScreen } from './features/settings/settings.ts';
import { installDefaultSet } from './storage/backup.ts';

try {
  await installDefaultSet();
} catch (error) {
  // Хранилище недоступно: экраны покажут причину сами.
  console.error(error);
}

startRouter({
  '/match': matchScreen,
  '/match/check': checkScreen,
  '/match/result': draftScreen,
  '/library': libraryScreen,
  '/library/book/:id': bookScreen,
  '/library/page/:id': pageScreen,
  '/markers': markersScreen,
  '/markers/shoot/:id': shootScreen,
  '/markers/zones': zonesScreen,
  '/markers/numbers': numbersScreen,
  '/markers/card/:id': cardScreen,
  '/markers/dropper/:number': dropperScreen,
  '/settings': settingsScreen,
});

startUpdates().catch((error: unknown) => console.warn('Работа без интернета не настроена', error));
