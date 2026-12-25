/**
 * Карта «какому цвету полоски принадлежит пиксель» в виде короткой строки.
 * Соседние строки картинки почти одинаковы, поэтому запоминается только то, что изменилось:
 * сколько пикселей повторяют строку выше, затем отрезок одного нового цвета, и так до конца.
 */

/** Незакрашенная бумага. Ею же считается всё выше первой строки. */
export const PAPER = 255;

export function packClasses(classes: Uint8Array, width: number): string {
  const bytes: number[] = [];
  const count = (n: number): void => {
    for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
    bytes.push(n);
  };
  const above = (i: number): number => (i < width ? PAPER : classes[i - width]);
  let i = 0;
  while (i < classes.length) {
    const start = i;
    while (i < classes.length && classes[i] === above(i)) i++;
    count(i - start);
    if (i === classes.length) break;
    const [from, value] = [i, classes[i]];
    while (i < classes.length && classes[i] === value && value !== above(i)) i++;
    bytes.push(value);
    count(i - from);
  }
  let text = '';
  for (let k = 0; k < bytes.length; k += 8192) text += String.fromCharCode(...bytes.slice(k, k + 8192));
  return btoa(text);
}

/** null — строка повреждена. */
export function unpackClasses(packed: string, width: number, height: number): Uint8Array | null {
  let text: string;
  try {
    text = atob(packed);
  } catch {
    return null;
  }
  const classes = new Uint8Array(width * height);
  let at = 0;
  let i = 0;
  const count = (): number => {
    let n = 0;
    for (let scale = 1; at < text.length; scale *= 128) {
      const byte = text.charCodeAt(at++);
      n += (byte & 127) * scale;
      if (byte < 128) break;
    }
    return n;
  };
  while (at < text.length) {
    for (let n = count(); n > 0 && i < classes.length; n--, i++) classes[i] = i < width ? PAPER : classes[i - width];
    if (at >= text.length) break;
    const value = text.charCodeAt(at++);
    for (let n = count(); n > 0 && i < classes.length; n--, i++) classes[i] = value;
  }
  return i === classes.length ? classes : null;
}
