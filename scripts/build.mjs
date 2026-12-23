/**
 * Сборка сайта: node scripts/build.mjs → dist/
 * Берёт только файлы, до которых можно дойти от index.html: у .ts снимает типы и меняет расширение, .js копирует.
 * Все пути относительные: сайт работает из любой папки любого статического сервера.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);

/** Ссылки на соседние модули: from '…', import '…', import('…'), new URL('…', import.meta.url). */
const IMPORTS = /(\bfrom\s*|\bimport\s*\(?\s*|\bnew\s+URL\(\s*)(['"])(\.{1,2}\/[^'"\n]+?)\.(ts|js)\2/g;
/** Ссылки index.html на исходники. */
const PAGE_LINKS = /(\s(?:src|href)=")\.\/(src\/[^"]+)(")/g;
const KEY = /sk-ant-[\w-]{12,}/;

const outputs = new Map();
const queue = [];
const seen = new Set();
const enqueue = (path) => {
  if (!seen.has(path)) {
    seen.add(path);
    queue.push(path);
  }
};
const toJs = (path) => path.replace(/\.ts$/, '.js');

const page = (await readFile(new URL('index.html', root), 'utf8')).replace(PAGE_LINKS, (_, before, path, after) => {
  enqueue(path);
  return `${before}./${toJs(path)}${after}`;
});

while (queue.length) {
  const path = queue.pop();
  const source = await readFile(new URL(path, root), 'utf8').catch(() => {
    throw new Error(`Нет файла ${path}: на него ссылается другой модуль`);
  });
  if (!/\.(ts|js)$/.test(path)) {
    outputs.set(path, source);
    continue;
  }
  if (outputs.has(toJs(path))) throw new Error(`Рядом с ${path} есть такой же файл с другим расширением: в dist/ они совпадут`);
  const plain = path.endsWith('.ts') ? stripTypeScriptTypes(source).replace(/[ \t]+$/gm, '') : source;
  const code = plain.replace(IMPORTS, (_, before, quote, target, extension) => {
    enqueue(posix.normalize(posix.join(posix.dirname(path), `${target}.${extension}`)));
    return `${before}${quote}${target}.js${quote}`;
  });
  outputs.set(toJs(path), code);
}

const publicDir = fileURLToPath(new URL('public/', root));
for (const entry of await readdir(publicDir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || entry.name.startsWith('.')) continue;
  const full = join(entry.parentPath, entry.name);
  outputs.set(relative(publicDir, full).replaceAll('\\', '/'), await readFile(full));
}

if (!outputs.has('sw.js')) throw new Error('Нет файла public/sw.js');
const worker = outputs.get('sw.js').toString('utf8');
outputs.delete('sw.js');

// Версия зависит от содержимого: изменился любой файл — обновится и кэш на телефоне.
const hash = createHash('sha256').update(page).update(worker);
for (const path of [...outputs.keys()].sort()) hash.update(path).update(outputs.get(path));
const version = hash.digest('hex').slice(0, 12);

const stamp = (html) => html.replace('name="app-version" content="dev"', `name="app-version" content="${version}"`);
outputs.set('index.html', stamp(page));
// Другие страницы сайта (guide/index.html) тоже включают работу без интернета: им нужна та же версия.
for (const [path, body] of outputs) {
  if (path !== 'index.html' && path.endsWith('.html')) outputs.set(path, stamp(body.toString('utf8')));
}
const files = [...outputs.keys()].sort();
outputs.set('sw.js', worker.replace("'__VERSION__'", `'${version}'`).replace("['__FILES__']", JSON.stringify(files)));
// GitHub Pages: не обрабатывать сайт движком Jekyll.
outputs.set('.nojekyll', '');

if (!outputs.get('index.html').includes(version) || !outputs.get('sw.js').includes(version)) {
  throw new Error('Версия не попала в index.html или sw.js: проверьте заготовки');
}
for (const [path, body] of outputs) {
  if (KEY.test(String(body))) throw new Error(`В файле ${path} похоже на ключ Claude API. Сборка остановлена.`);
}

await rm(dist, { recursive: true, force: true });
for (const [path, body] of outputs) {
  const target = new URL(path, dist);
  await mkdir(dirname(fileURLToPath(target)), { recursive: true });
  await writeFile(target, body);
}
console.log(`dist/: файлов ${outputs.size}, версия ${version}`);
