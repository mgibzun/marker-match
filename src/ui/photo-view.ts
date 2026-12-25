/**
 * Просмотр фото: масштаб и перемещение касаниями и мышью, рисунок поверх фото,
 * перетаскиваемые точки с лупой (ТЗ FR-7). Все координаты снаружи — пиксели фото.
 */
import type { Point } from '../core/index.ts';
import { h } from './dom.ts';
import { icon } from './icons.ts';

export interface Picture {
  bitmap: CanvasImageSource;
  width: number;
  height: number;
}

/** Кисть для рисунка поверх фото. Толщины и размеры — в точках экрана, а не фото. */
export interface Pen {
  ctx: CanvasRenderingContext2D;
  /** Точек экрана в одном пикселе фото. */
  scale: number;
  at(point: Point): Point;
  polygon(points: readonly Point[], color: string, width: number): void;
  dot(point: Point, radius: number, color: string): void;
  /** Подпись на плашке. alert — на неё нужно обратить внимание. */
  tag(text: string, point: Point, size: number, alert?: boolean): void;
}

/** Отметка на вырезке: четырёхугольник или кружок, в пикселях фото. */
export type Mark = readonly Point[] | { center: Point; radius: number };

export interface PhotoViewOptions {
  picture: Picture;
  label: string;
  overlay?: (pen: Pen) => void;
  onTap?: (point: Point) => void;
  /** Масштаб сменился: кто меряет «в точках экрана», должен померить заново. */
  onZoom?: () => void;
}

export interface HandleOptions {
  points: Point[];
  /** Подписи на метках: '1', '2'… Пустая строка — без подписи. */
  marks: string[];
  /** Названия для озвучивания. */
  names: string[];
  onMove: (points: Point[]) => void;
  onRelease?: (points: Point[]) => void;
}

const MAX_SCALE = 14;
const LOUPE = 132;
/** Ближе этого метки мешают друг другу под пальцем. */
const GRIP_GAP = 46;

export class PhotoView {
  readonly el: HTMLElement;
  readonly #picture: Picture;
  readonly #options: PhotoViewOptions;
  readonly #canvas: HTMLCanvasElement;
  readonly #loupe: HTMLCanvasElement;
  readonly #resize: ResizeObserver;
  #width = 0;
  #height = 0;
  #scale = 1;
  #x = 0;
  #y = 0;
  #focus: { points: readonly Point[]; padding: number } | null = null;
  #handles: { button: HTMLButtonElement; point: Point }[] = [];
  #handleOptions: HandleOptions | null = null;
  #dragged: Point | null = null;
  /** Метка, которую двигали последней: к ней приближает «плюс». */
  #last = -1;
  #queued = false;

  constructor(options: PhotoViewOptions) {
    this.#options = options;
    this.#picture = options.picture;
    this.#canvas = h('canvas', { role: 'img', 'aria-label': options.label });
    this.#loupe = h('canvas', { class: 'loupe', hidden: true, 'aria-hidden': 'true' });
    const tool = (name: 'plus' | 'minus' | 'frame', label: string, run: () => void): HTMLElement =>
      h('button', { type: 'button', class: 'icon-button', 'aria-label': label, on: { click: run } }, icon(name));
    this.el = h(
      'div',
      { class: 'photo-view' },
      this.#canvas,
      this.#loupe,
      h(
        'div',
        { class: 'photo-tools' },
        tool('plus', 'Приблизить', () => this.#zoomIn()),
        tool('minus', 'Отдалить', () => this.#zoomAt(this.#width / 2, this.#height / 2, 1 / 1.7)),
        tool('frame', 'Показать фото целиком', () => this.focus(null)),
      ),
    );
    this.#listen();
    this.#resize = new ResizeObserver(() => this.#measure());
    this.#resize.observe(this.el);
  }

  destroy(): void {
    this.#resize.disconnect();
  }

  /** Точек экрана в одном пикселе фото. */
  get scale(): number {
    return this.#scale;
  }

  /** Показать область фото целиком с полями (доля размера). null — всё фото. */
  focus(points: readonly Point[] | null, padding = 0.08): void {
    const { width, height } = this.#picture;
    this.#focus = points
      ? { points, padding }
      : { points: [{ x: 0, y: 0 }, { x: width, y: height }], padding: 0 };
    this.#applyFocus();
  }

  setHandles(options: HandleOptions | null): void {
    for (const { button } of this.#handles) button.remove();
    if (options?.points.length !== this.#handles.length) this.#last = -1;
    this.#handleOptions = options;
    this.#handles = (options?.points ?? []).map((point, i) => {
      const button = h(
        'button',
        { type: 'button', class: 'photo-handle', 'aria-label': options?.names[i] },
        h('span', null, options?.marks[i] ?? ''),
      );
      this.#listenHandle(button, i);
      this.el.append(button);
      return { button, point: { ...point } };
    });
    this.redraw();
  }

  redraw(): void {
    if (this.#queued) return;
    this.#queued = true;
    const run = (): void => {
      this.#queued = false;
      this.#draw();
    };
    if (document.hidden) setTimeout(run, 0);
    else requestAnimationFrame(run);
  }

  /* ---------- Размеры и масштаб ---------- */

  #measure(): void {
    const { clientWidth, clientHeight } = this.el;
    if (!clientWidth || !clientHeight || (clientWidth === this.#width && clientHeight === this.#height)) return;
    const first = this.#width === 0;
    const middle = this.#toPhoto(this.#width / 2, this.#height / 2);
    this.#width = clientWidth;
    this.#height = clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.#canvas.width = Math.round(clientWidth * dpr);
    this.#canvas.height = Math.round(clientHeight * dpr);
    if (first || this.#focus) {
      if (this.#focus) this.#applyFocus();
      else this.focus(null);
    } else {
      this.#x = this.#width / 2 - middle.x * this.#scale;
      this.#y = this.#height / 2 - middle.y * this.#scale;
      this.#settle();
    }
  }

  #applyFocus(): void {
    if (!this.#focus || !this.#width) return;
    const { points, padding } = this.#focus;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const room = 1 - 2 * padding;
    this.#scale = this.#limit(
      Math.min((this.#width * room) / Math.max(1, right - left), (this.#height * room) / Math.max(1, bottom - top)),
    );
    this.#x = this.#width / 2 - ((left + right) / 2) * this.#scale;
    this.#y = this.#height / 2 - ((top + bottom) / 2) * this.#scale;
    this.#settle();
    this.#options.onZoom?.();
  }

  #fit(): number {
    return Math.min(this.#width / this.#picture.width, this.#height / this.#picture.height);
  }

  #limit(scale: number): number {
    const fit = this.#fit();
    return Math.min(Math.max(scale, fit), Math.max(MAX_SCALE, fit));
  }

  /** Фото не уезжает за край: если оно меньше окна — стоит по центру. */
  #settle(): void {
    const clamp = (offset: number, view: number, size: number): number =>
      size <= view ? (view - size) / 2 : Math.min(view * 0.4, Math.max(view * 0.6 - size, offset));
    this.#x = clamp(this.#x, this.#width, this.#picture.width * this.#scale);
    this.#y = clamp(this.#y, this.#height, this.#picture.height * this.#scale);
    this.redraw();
  }

  #zoomAt(x: number, y: number, factor: number): void {
    const before = this.#toPhoto(x, y);
    this.#focus = null;
    this.#scale = this.#limit(this.#scale * factor);
    this.#x = x - before.x * this.#scale;
    this.#y = y - before.y * this.#scale;
    this.#settle();
    this.#options.onZoom?.();
  }

  /** Приближает к последней метке или к середине меток, если они видны; иначе — к середине окна. */
  #zoomIn(): void {
    const points = this.#handles.map(({ point }) => point);
    const anchor = points[this.#last] ?? {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const x = anchor.x * this.#scale + this.#x;
    const y = anchor.y * this.#scale + this.#y;
    const middle = { x: this.#width / 2, y: this.#height / 2 };
    if (points.length > 0 && x >= 0 && y >= 0 && x <= this.#width && y <= this.#height) {
      this.#x += (middle.x - x) / 2;
      this.#y += (middle.y - y) / 2;
      this.#zoomAt((middle.x + x) / 2, (middle.y + y) / 2, 1.7);
    } else this.#zoomAt(middle.x, middle.y, 1.7);
  }

  #toPhoto(x: number, y: number): Point {
    return { x: (x - this.#x) / this.#scale, y: (y - this.#y) / this.#scale };
  }

  #local(event: { clientX: number; clientY: number }): Point {
    const box = this.el.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  /* ---------- Жесты ---------- */

  #listen(): void {
    const pointers = new Map<number, Point>();
    let moved = 0;
    let lastTap = 0;
    let many = false;
    const spread = (): { x: number; y: number; size: number } => {
      const points = [...pointers.values()];
      const a = points[0];
      const b = points[1] ?? a;
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, size: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    this.#canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      this.#canvas.setPointerCapture(event.pointerId);
      if (pointers.size === 0) {
        moved = 0;
        many = false;
      }
      if (pointers.size < 2) pointers.set(event.pointerId, this.#local(event));
      if (pointers.size === 2) many = true;
    });
    this.#canvas.addEventListener('pointermove', (event) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const before = spread();
      const point = this.#local(event);
      pointers.set(event.pointerId, point);
      const after = spread();
      moved += Math.hypot(point.x - previous.x, point.y - previous.y);
      if (moved < 6) return;
      this.#focus = null;
      this.#x += after.x - before.x;
      this.#y += after.y - before.y;
      if (before.size > 0 && after.size > 0) this.#zoomAt(after.x, after.y, after.size / before.size);
      else this.#settle();
    });
    const end = (event: PointerEvent): void => {
      const point = pointers.get(event.pointerId);
      pointers.delete(event.pointerId);
      if (!point || moved >= 6 || many || event.type !== 'pointerup') return;
      if (event.timeStamp - lastTap < 300) {
        lastTap = 0;
        this.#zoomAt(point.x, point.y, this.#scale > this.#fit() * 4 ? 0.01 : 2.5);
        return;
      }
      lastTap = event.timeStamp;
      this.#options.onTap?.(this.#toPhoto(point.x, point.y));
    };
    this.#canvas.addEventListener('pointerup', end);
    this.#canvas.addEventListener('pointercancel', end);
    this.#canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const { x, y } = this.#local(event);
        this.#zoomAt(x, y, Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)));
      },
      { passive: false },
    );
  }

  #listenHandle(button: HTMLButtonElement, index: number): void {
    let offset: Point | null = null;
    const moveTo = (point: Point): void => {
      const { width, height } = this.#picture;
      const next = { x: Math.min(width, Math.max(0, point.x)), y: Math.min(height, Math.max(0, point.y)) };
      this.#handles[index].point = next;
      this.#last = index;
      this.#handleOptions?.onMove(this.#handlePoints());
      this.redraw();
    };
    const release = (): void => {
      if (!offset) return;
      offset = null;
      this.#dragged = null;
      this.#handleOptions?.onRelease?.(this.#handlePoints());
      this.redraw();
    };
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.focus({ preventScroll: true });
      button.setPointerCapture(event.pointerId);
      const pointer = this.#local(event);
      const { point } = this.#handles[index];
      offset = { x: point.x * this.#scale + this.#x - pointer.x, y: point.y * this.#scale + this.#y - pointer.y };
      this.#dragged = pointer;
      this.redraw();
    });
    button.addEventListener('pointermove', (event) => {
      if (!offset) return;
      const pointer = this.#local(event);
      this.#dragged = pointer;
      moveTo(this.#toPhoto(pointer.x + offset.x, pointer.y + offset.y));
    });
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    button.addEventListener('keydown', (event) => {
      const step = arrows[event.key];
      if (!step) return;
      event.preventDefault();
      const size = (event.shiftKey ? 12 : 2) / this.#scale;
      const { point } = this.#handles[index];
      moveTo({ x: point.x + step[0] * size, y: point.y + step[1] * size });
    });
    button.addEventListener('keyup', (event) => {
      if (event.key in arrows) this.#handleOptions?.onRelease?.(this.#handlePoints());
    });
  }

  #handlePoints(): Point[] {
    return this.#handles.map(({ point }) => ({ ...point }));
  }

  /* ---------- Рисование ---------- */

  #draw(): void {
    if (!this.#width) return;
    this.#paint(this.#canvas, this.#width, this.#height, this.#scale, this.#x, this.#y);
    const ctx = this.#canvas.getContext('2d');
    const grips = this.#grips();
    this.#handles.forEach(({ button }, i) => {
      const { corner, grip } = grips[i];
      button.style.transform = `translate(${grip.x}px, ${grip.y}px)`;
      button.classList.toggle('dragging', this.#dragged !== null && button === document.activeElement);
      if (ctx && Math.hypot(grip.x - corner.x, grip.y - corner.y) > 3) drawLeader(ctx, corner, grip);
    });
    this.#drawLoupe();
  }

  /** Где на экране углы и где за них браться: у тонкой полоски метки раздвинуты в стороны от угла. */
  #grips(): { corner: Point; grip: Point }[] {
    const corners = this.#handles.map(({ point }) => ({
      x: point.x * this.#scale + this.#x,
      y: point.y * this.#scale + this.#y,
    }));
    return corners.map((corner, i) => {
      const grip = { ...corner };
      corners.forEach((other, j) => {
        const distance = Math.hypot(corner.x - other.x, corner.y - other.y);
        if (i === j || distance >= GRIP_GAP) return;
        const push = (GRIP_GAP - distance) / 2;
        grip.x += distance > 0.5 ? ((corner.x - other.x) / distance) * push : 0;
        grip.y += distance > 0.5 ? ((corner.y - other.y) / distance) * push : i < j ? -push : push;
      });
      return { corner, grip };
    });
  }

  #drawLoupe(): void {
    const active = this.#dragged && this.#handles.find(({ button }) => button === document.activeElement);
    this.#loupe.hidden = !active;
    if (!active || !this.#dragged) return;
    // Лупа всегда в верхнем углу, дальнем от пальца.
    this.#loupe.classList.toggle('right', this.#dragged.x < this.#width / 2);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.#loupe.width = LOUPE * dpr;
    this.#loupe.height = LOUPE * dpr;
    const scale = Math.max(this.#scale * 2.5, Math.min(2, this.#scale * 8));
    const { x, y } = active.point;
    this.#paint(this.#loupe, LOUPE, LOUPE, scale, LOUPE / 2 - x * scale, LOUPE / 2 - y * scale);
    const ctx = this.#loupe.getContext('2d');
    if (!ctx) return;
    for (const [width, color] of [
      [3, 'rgb(255 255 255 / 0.9)'],
      [1, '#1f1a16'],
    ] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(LOUPE / 2 - 12, LOUPE / 2);
      ctx.lineTo(LOUPE / 2 + 12, LOUPE / 2);
      ctx.moveTo(LOUPE / 2, LOUPE / 2 - 12);
      ctx.lineTo(LOUPE / 2, LOUPE / 2 + 12);
      ctx.stroke();
    }
  }

  #paint(canvas: HTMLCanvasElement, width: number, height: number, scale: number, x: number, y: number): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = canvas.width / width;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#e9e2d8';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(this.#picture.bitmap, x, y, this.#picture.width * scale, this.#picture.height * scale);
    this.#options.overlay?.(makePen(ctx, scale, x, y));
  }
}

const HALO = 'rgb(20 16 12 / 0.55)';

/** Точка в самом углу и выноска к метке, за которую его тянут. */
function drawLeader(ctx: CanvasRenderingContext2D, corner: Point, grip: Point): void {
  const distance = Math.hypot(grip.x - corner.x, grip.y - corner.y);
  const rim = Math.max(0, 1 - 16 / distance);
  for (const [width, radius, color] of [
    [4, 4.5, HALO],
    [2, 3.5, '#fff'],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(corner.x, corner.y);
    ctx.lineTo(corner.x + (grip.x - corner.x) * rim, corner.y + (grip.y - corner.y) * rim);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(corner.x, corner.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function makePen(ctx: CanvasRenderingContext2D, scale: number, x: number, y: number): Pen {
  const at = (p: Point): Point => ({ x: p.x * scale + x, y: p.y * scale + y });
  return {
    ctx,
    scale,
    at,
    polygon(points, color, width) {
      ctx.beginPath();
      points.forEach((point, i) => {
        const p = at(point);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.lineJoin = 'round';
      // Тёмная подложка: контур виден и на светлом, и на тёмном цвете.
      ctx.lineWidth = width + 1.5;
      ctx.strokeStyle = HALO;
      ctx.stroke();
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    },
    dot(point, radius, color) {
      const p = at(point);
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = HALO;
      ctx.stroke();
    },
    tag(text, point, size, alert = false) {
      const p = at(point);
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const half = Math.max(size * 0.62, ctx.measureText(text).width / 2 + size * 0.28);
      ctx.beginPath();
      ctx.roundRect(p.x - half, p.y - size * 0.66, half * 2, size * 1.32, size * 0.3);
      ctx.fillStyle = alert ? '#c9871a' : 'rgb(255 255 255 / 0.94)';
      ctx.fill();
      ctx.fillStyle = alert ? '#ffffff' : '#2b2520';
      ctx.fillText(text, p.x, p.y + size * 0.06);
    },
  };
}

/**
 * Вырезать четырёхугольник с фото и поставить его ровно: сторона [0]→[1] становится верхней.
 * Без учёта перспективы — для маленьких картинок этого достаточно.
 */
export function cutOut(picture: Picture, quad: readonly Point[], width: number, height: number, mark?: Mark): HTMLCanvasElement {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = h('canvas', { width: Math.round(width * dpr), height: Math.round(height * dpr), 'aria-hidden': 'true' });
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  paintCutOut(canvas, picture, quad, mark);
  return canvas;
}

export function paintCutOut(canvas: HTMLCanvasElement, picture: Picture, [p0, p1, , p3]: readonly Point[], mark?: Mark): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // Стороны вырезки в пикселях фото на один пиксель холста, затем обратное преобразование.
  const ax = (p1.x - p0.x) / canvas.width;
  const ay = (p1.y - p0.y) / canvas.width;
  const bx = (p3.x - p0.x) / canvas.height;
  const by = (p3.y - p0.y) / canvas.height;
  const det = ax * by - bx * ay;
  if (!det) return;
  const [a, b, c, d] = [by / det, -ay / det, -bx / det, ax / det];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#e9e2d8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(a, b, c, d, -(a * p0.x + c * p0.y), -(b * p0.x + d * p0.y));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture.bitmap, 0, 0, picture.width, picture.height);
  if (!mark) return;
  // Холст уже в координатах фото, поэтому толщину линии переводим из точек экрана.
  const thin = (canvas.width / (canvas.clientWidth || parseFloat(canvas.style.width) || canvas.width)) * Math.sqrt(Math.abs(det));
  ctx.beginPath();
  if ('radius' in mark) ctx.arc(mark.center.x, mark.center.y, mark.radius, 0, Math.PI * 2);
  else {
    mark.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  for (const [width, color] of [
    [4, HALO],
    [2, '#fff'],
  ] as const) {
    ctx.lineWidth = width * thin;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
}
