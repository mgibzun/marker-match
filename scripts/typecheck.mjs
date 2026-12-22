/**
 * Проверка типов всего проекта: npm run typecheck
 *
 * Пакет typescript установить нельзя, поэтому берётся компилятор из состава VS Code.
 * Свой путь: переменная окружения MARKER_MATCH_TYPESCRIPT — файл typescript.js, папка с ним
 * или папка установки VS Code.
 *
 * Три набора настроек:
 *   tsconfig.core.json — src/core и src/ai, без DOM;
 *   tsconfig.json      — интерфейс, с DOM, без модулей Node;
 *   tsconfig.node.json — tests и scripts.
 * Кроме типов проверяется то, чего компилятор не видит, а Node и сборка требуют:
 * синтаксис снимается без преобразования кода (нет enum, namespace, свойств-параметров),
 * а импорт './x.js' не подменяет собой './x.ts' (компилятор такое пропускает, Node — нет).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIGS = ['tsconfig.core.json', 'tsconfig.json', 'tsconfig.node.json'];
const SOURCES = ['src', 'tests', 'scripts'];
const VARIABLE = 'MARKER_MATCH_TYPESCRIPT';

// stripTypeScriptTypes помечена в Node как экспериментальная и печатает предупреждение при вызове.
process.removeAllListeners('warning');

process.exitCode = main();

function main() {
  const compiler = findCompiler();
  if (!compiler) return 2;
  const ts = createRequire(import.meta.url)(compiler);
  const start = performance.now();
  const errors = [...checkTypes(ts), ...checkSources(ts)];
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  if (errors.length) {
    console.error(errors.join('\n'));
    console.error(`\nОшибок: ${errors.length} (TypeScript ${ts.version}, ${seconds} с)`);
    return 1;
  }
  console.log(`Типы в порядке: ${CONFIGS.join(', ')} (TypeScript ${ts.version}, ${seconds} с)`);
  return 0;
}

/* ---------- Поиск компилятора ---------- */

function findCompiler() {
  const custom = process.env[VARIABLE];
  if (custom) {
    const found = isFile(custom) ? custom : insideEditor(custom)[0] ?? asFile(join(custom, 'typescript.js'));
    if (!found) console.error(`${VARIABLE}=${custom}: typescript.js там не найден.`);
    return found && resolve(found);
  }
  const own = asFile(join(root, 'node_modules', 'typescript', 'lib', 'typescript.js'));
  const found = own ? [own] : editorFolders().flatMap(insideEditor);
  if (!found.length) {
    console.error(
      [
        'Компилятор TypeScript не найден.',
        'Скрипт берёт его из состава VS Code: extensions/node_modules/typescript/lib/typescript.js.',
        `Установите VS Code или укажите путь в переменной ${VARIABLE}:`,
        `  PowerShell: $env:${VARIABLE} = 'D:\\Apps\\Microsoft VS Code'`,
        'Проверенные папки:',
        ...editorFolders().map((folder) => `  ${folder}`),
      ].join('\n'),
    );
    return null;
  }
  return found.sort((a, b) => compareVersions(versionOf(b), versionOf(a)))[0];
}

/** Обычные места установки VS Code и редакторов на его основе. */
function editorFolders() {
  const { env, platform } = process;
  if (platform === 'win32') {
    const bases = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']];
    const names = ['Microsoft VS Code', 'Microsoft VS Code Insiders', 'VSCodium', 'cursor', 'Windsurf'];
    return bases.filter(Boolean).flatMap((base) => names.map((name) => join(base, name)));
  }
  if (platform === 'darwin') {
    const names = ['Visual Studio Code', 'Visual Studio Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];
    return ['/Applications', join(env.HOME ?? '', 'Applications')].flatMap((base) =>
      names.map((name) => join(base, `${name}.app`, 'Contents')),
    );
  }
  return ['/usr/share/code', '/usr/lib/code', '/opt/visual-studio-code', '/usr/share/codium', '/snap/code/current/usr/share/code'];
}

/** Новые версии VS Code для Windows кладут файлы в подпапку с номером сборки. */
function insideEditor(folder) {
  const inner = isFolder(folder)
    ? readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(folder, e.name))
    : [];
  const tail = join('app', 'extensions', 'node_modules', 'typescript', 'lib', 'typescript.js');
  return [folder, ...inner]
    .flatMap((base) => ['resources', 'Resources'].map((name) => asFile(join(base, name, tail))))
    .filter((path, i, all) => path && all.findIndex((other) => other?.toLowerCase() === path.toLowerCase()) === i);
}

function versionOf(compiler) {
  try {
    return JSON.parse(readFileSync(join(dirname(compiler), '..', 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(/[.-]/).map((part) => Number(part) || 0));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}
function isFolder(path) {
  return existsSync(path) && statSync(path).isDirectory();
}
function asFile(path) {
  return isFile(path) ? path : undefined;
}

/* ---------- Проверки ---------- */

function checkTypes(ts) {
  const formatHost = {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  };
  // Файл, входящий в несколько наборов, разбирается один раз: библиотека DOM велика.
  const parsed = new Map();
  const seen = new Set();
  const errors = [];
  for (const name of CONFIGS) {
    const { config, error } = ts.readConfigFile(join(root, name), ts.sys.readFile);
    const settings = error ? null : ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, join(root, name));
    // «Нет входных файлов» (18003): папка набора ещё пуста, это не ошибка.
    const problems = error ? [error] : settings.errors.filter((e) => e.code !== 18003);
    let diagnostics = problems;
    if (settings && !problems.length && settings.fileNames.length) {
      const host = ts.createCompilerHost(settings.options);
      const read = host.getSourceFile.bind(host);
      host.getSourceFile = (file, options, ...rest) => {
        // Разбор зависит ещё и от формата модуля, который Node определяет по package.json.
        const key = `${file}|${options?.impliedNodeFormat ?? ''}`;
        if (!parsed.has(key)) parsed.set(key, read(file, options, ...rest));
        return parsed.get(key);
      };
      const program = ts.createProgram({ rootNames: settings.fileNames, options: settings.options, host });
      diagnostics = ts.getPreEmitDiagnostics(program);
    }
    for (const diagnostic of diagnostics) {
      const text = ts.formatDiagnostic(diagnostic, formatHost).trimEnd();
      if (seen.has(text)) continue;
      seen.add(text);
      errors.push(`${text}  [${name}]`);
    }
  }
  return errors;
}

function checkSources(ts) {
  const errors = [];
  for (const file of SOURCES.flatMap((folder) => listSources(join(root, folder)))) {
    const text = readFileSync(file, 'utf8');
    const name = relative(root, file).replaceAll('\\', '/');
    if (!file.endsWith('.d.ts')) {
      try {
        stripTypeScriptTypes(text);
      } catch (error) {
        errors.push(`${name}: Node не может снять типы: ${String(error.message).split('\n')[0]}`);
      }
    }
    for (const { fileName, pos } of ts.preProcessFile(text, true, true).importedFiles) {
      if (!/^\..*\.m?jsx?$/.test(fileName) || isFile(resolve(dirname(file), fileName))) continue;
      const line = text.slice(0, pos).split('\n').length;
      errors.push(`${name}(${line}): импорт '${fileName}': такого файла нет, укажите настоящее расширение .ts`);
    }
  }
  return errors;
}

function listSources(folder) {
  if (!isFolder(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}
