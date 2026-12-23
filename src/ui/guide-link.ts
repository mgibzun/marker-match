/** Ссылка на справку. Это отдельная страница сайта: public/guide/. */
import { h } from './dom.ts';
import { icon } from './icons.ts';

export const guideLink = (): HTMLElement => h('a', { class: 'button', href: './guide/' }, icon('help'), 'Как пользоваться');
