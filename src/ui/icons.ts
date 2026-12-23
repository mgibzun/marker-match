/** Значки интерфейса: контуры 24×24, цвет берут от текста. */
const PATHS = {
  camera: 'M4 8h3l1.500-2.500h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 16.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7z',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3.500 17l5-5 4 4 3-3 5 4.500M15.500 9.500h.01',
  match: 'M4 5h5v5H4zM4 14h5v5H4zM13 7.500h7M17.500 5l2.500 2.500-2.500 2.500M13 16.500h7M17.500 14l2.500 2.500-2.500 2.500',
  book: 'M5 4.500h12a2 2 0 0 1 2 2v13H7a2 2 0 0 1-2-2zM5 17.500a2 2 0 0 1 2-2h12M9 8.500h6',
  markers: 'M5 20v-9l2-5 2 5v9zM5 12h4M11 20V8l2-5 2 5v12zM11 9h4M17 20v-7l1.500-4 1.500 4v7z',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400zM9 19.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400z',
  back: 'M14.500 5l-7 7 7 7',
  next: 'M9.500 5l7 7-7 7',
  down: 'M6 9.500l6 6 6-6',
  more: 'M5.500 12h.01M12 12h.01M18.500 12h.01',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  flip: 'M4 9h14M14.500 5.500L18 9l-3.500 3.500M20 16H6M9.500 12.500L6 16l3.500 3.500',
  frame: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4',
  lock: 'M6.500 11h11v8.500h-11zM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  warn: 'M12 4.500l8.500 15h-17zM12 10v4.500M12 17h.01',
  arrow: 'M5 12h13M13.500 7.500L18 12l-4.500 4.500',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v1.500M12 19.500V21M3 12h1.500M19.500 12H21M5.600 5.600l1 1M17.400 17.400l1 1M18.400 5.600l-1 1M6.600 17.400l-1 1',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.500 9.500a2.500 2.500 0 1 1 3.600 2.200c-.7.400-1.100.9-1.100 1.800M12 16.700h.01',
  dropper: 'M13 6.500l4.500 4.500M18.500 10l1.200-1.200a2.300 2.300 0 0 0-3.300-3.300L15.200 6.700M14 7.500L5.500 16 5 19l3-.5 8.500-8.500',
} as const;

export type IconName = keyof typeof PATHS;

const NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
