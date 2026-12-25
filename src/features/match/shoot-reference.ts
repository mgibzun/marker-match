/** Съёмка цветного образца: для нового подбора или для превью к уже готовому коду. */
import { demoReferencePhoto } from '../../app/demo-picture.ts';
import type { Screen } from '../../app/router.ts';
import { h } from '../../ui/dom.ts';
import { photoButtons, shootingTips } from '../photo/pick.ts';
import { openReferencePhoto } from './check.ts';
import { findTarget } from './target.ts';

export async function referenceScreen([id]: string[]): Promise<Screen | string> {
  const target = await findTarget(id);
  if (!target && id !== 'new') return '/match';
  return {
    title: 'Цветной образец',
    tab: 'match',
    back: target?.back ?? '/match',
    focused: true,
    body: [
      h(
        'p',
        { class: 'lead' },
        target
          ? 'Сфотографируйте готовую картинку этой же страницы, обычно она в конце книги. Приложение перекрасит её вашими маркерами.'
          : 'Сфотографируйте готовую картинку страницы вместе с её полоской цветов, обычно она в конце книги. Саму страницу снимать не нужно.',
      ),
      photoButtons({
        cameraLabel: 'Сфотографировать образец',
        sample: { url: () => demoReferencePhoto(target?.legend), label: 'Взять рисованный образец' },
        onPhoto: (photo) => openReferencePhoto(photo, target),
      }),
      shootingTips('Картинка и её полоска с цветами видны целиком и занимают почти весь кадр'),
    ],
  };
}
