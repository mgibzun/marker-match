/**
 * Сервер для разработки: node scripts/dev-server.mjs [порт]
 * Отдаёт исходники как есть, у .ts снимает типы на лету. Ничего не кэширует.
 * Наружу видны только index.html, src/, public/ (в корне, у папок — их index.html) и samples/ (для ?demo=1).
 * Остальное, в том числе .env.local, недоступно: сервер виден в локальной сети.
 */
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { networkInterfaces } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] ?? process.env.PORT ?? 5173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** Адрес запроса → файл на диске. null — такого наружу не отдаём. */
function locate(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.some((part) => part.startsWith('.') || /[\\:\0]/.test(part))) return null;
  if (parts.length === 0) return join(root, 'index.html');
  if (parts[0] === 'index.html' && parts.length === 1) return join(root, 'index.html');
  if (parts[0] === 'src' || parts[0] === 'samples') return join(root, ...parts);
  // Адрес папки, например /guide/, открывает её index.html, как на GitHub Pages.
  if (pathname.endsWith('/')) parts.push('index.html');
  return join(root, 'public', ...parts);
}

const server = createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  const plain = 'text/plain; charset=utf-8';
  if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, plain, 'Только GET');

  let file;
  try {
    file = locate(decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname));
  } catch {
    return send(400, plain, 'Непонятный адрес');
  }
  const type = file && TYPES[extname(file)];
  if (!file || !type || !(await stat(file).catch(() => null))?.isFile()) return send(404, plain, 'Нет такого файла');

  try {
    const body = await readFile(file);
    if (extname(file) !== '.ts') return send(200, type, body);
    return send(200, type, stripTypeScriptTypes(body.toString('utf8')));
  } catch (error) {
    console.error(`${file}: ${error.message}`);
    // Ошибка видна и в консоли браузера, а не только здесь.
    return send(500, type, `throw new Error(${JSON.stringify(`${request.url}: ${error.message}`)});`);
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Порт ${port} занят: сервер уже запущен?` : error);
  process.exit(1);
});

server.listen(port, () => {
  console.log(`На этом компьютере: http://localhost:${port}/`);
  console.log(`Демонстрация:       http://localhost:${port}/?demo=1`);
  for (const list of Object.values(networkInterfaces())) {
    for (const { address, family, internal } of list ?? []) {
      if (family === 'IPv4' && !internal) console.log(`В локальной сети:   http://${address}:${port}/`);
    }
  }
});
