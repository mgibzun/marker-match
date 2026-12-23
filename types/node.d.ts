/**
 * Заглушки модулей Node для тестов и скриптов: пакет @types/node установить нельзя.
 * Описано то, чем пользуется проект. Не хватает функции или модуля — допишите сюда.
 * К интерфейсу файл не подключён: импорт node:* из src/ — ошибка.
 */

interface ImportMeta {
  readonly url: string;
  readonly filename: string;
  readonly dirname: string;
  readonly main: boolean;
}

interface Buffer extends Uint8Array {
  toString(encoding?: BufferEncoding): string;
  equals(other: Uint8Array): boolean;
  readUInt32BE(offset?: number): number;
  writeUInt32BE(value: number, offset?: number): number;
  subarray(start?: number, end?: number): Buffer;
}
type BufferEncoding = 'utf8' | 'utf-8' | 'base64' | 'base64url' | 'hex' | 'latin1' | 'ascii';
declare var Buffer: {
  from(data: string, encoding?: BufferEncoding): Buffer;
  from(data: ArrayBuffer | ArrayLike<number>): Buffer;
  alloc(size: number, fill?: number): Buffer;
  concat(list: readonly Uint8Array[]): Buffer;
  byteLength(data: string, encoding?: BufferEncoding): number;
  isBuffer(value: unknown): value is Buffer;
};

interface NodeProcess {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  readonly platform: string;
  readonly version: string;
  exitCode: number | undefined;
  cwd(): string;
  exit(code?: number): never;
  on(event: string, listener: (...args: any[]) => void): void;
  readonly stdout: { write(text: string): boolean };
  readonly stderr: { write(text: string): boolean };
}
declare var process: NodeProcess;

declare module 'node:process' {
  export default process;
}

declare module 'node:assert/strict' {
  type Expected = RegExp | (new (...args: any[]) => unknown) | ((error: any) => boolean) | object;
  function assert(value: unknown, message?: string | Error): asserts value;
  namespace assert {
    function ok(value: unknown, message?: string | Error): asserts value;
    function fail(message?: string | Error): never;
    function equal<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
    function notEqual(actual: unknown, expected: unknown, message?: string | Error): void;
    function deepEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
    function notDeepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
    function match(value: string, pattern: RegExp, message?: string | Error): void;
    function doesNotMatch(value: string, pattern: RegExp, message?: string | Error): void;
    function throws(run: () => unknown, expected?: Expected, message?: string | Error): void;
    function doesNotThrow(run: () => unknown, message?: string | Error): void;
    function rejects(run: Promise<unknown> | (() => Promise<unknown>), expected?: Expected, message?: string | Error): Promise<void>;
    function doesNotReject(run: Promise<unknown> | (() => Promise<unknown>), message?: string | Error): Promise<void>;
  }
  export default assert;
}

declare module 'node:test' {
  export interface TestOptions {
    skip?: boolean | string;
    todo?: boolean | string;
    only?: boolean;
    timeout?: number;
    concurrency?: number | boolean;
    signal?: AbortSignal;
  }
  export interface MockCall<A extends unknown[], R> {
    arguments: A;
    result?: R;
    error?: unknown;
  }
  export type MockFunction<A extends unknown[], R> = ((...args: A) => R) & {
    mock: {
      calls: MockCall<A, R>[];
      callCount(): number;
      resetCalls(): void;
      restore(): void;
      mockImplementation(implementation: (...args: A) => R): void;
      mockImplementationOnce(implementation: (...args: A) => R, onCall?: number): void;
    };
  };
  export interface MockTracker {
    fn<A extends unknown[], R>(implementation?: (...args: A) => R): MockFunction<A, R>;
    method(object: object, name: string, implementation?: (...args: any[]) => unknown): MockFunction<any[], any>;
    reset(): void;
    restoreAll(): void;
    timers: {
      enable(options?: { apis?: ('setTimeout' | 'setInterval' | 'setImmediate' | 'Date')[]; now?: number | Date }): void;
      tick(milliseconds: number): void;
      runAll(): void;
      reset(): void;
    };
  }
  export interface TestContext {
    readonly name: string;
    readonly signal: AbortSignal;
    readonly mock: MockTracker;
    diagnostic(message: string): void;
    skip(message?: string): void;
    todo(message?: string): void;
    before(run: () => void | Promise<void>): void;
    after(run: () => void | Promise<void>): void;
    beforeEach(run: () => void | Promise<void>): void;
    afterEach(run: () => void | Promise<void>): void;
    test: TestFunction;
  }
  type TestBody = (context: TestContext) => void | Promise<void>;
  export interface TestFunction {
    (name: string, run: TestBody): Promise<void>;
    (name: string, options: TestOptions, run: TestBody): Promise<void>;
    skip(name: string, run?: TestBody): Promise<void>;
    todo(name: string, run?: TestBody): Promise<void>;
    only(name: string, run?: TestBody): Promise<void>;
  }
  export const test: TestFunction;
  export const it: TestFunction;
  export function describe(name: string, run: () => void): void;
  export function describe(name: string, options: TestOptions, run: () => void): void;
  export function before(run: () => void | Promise<void>): void;
  export function after(run: () => void | Promise<void>): void;
  export function beforeEach(run: () => void | Promise<void>): void;
  export function afterEach(run: () => void | Promise<void>): void;
  export const mock: MockTracker;
  export default test;
}

declare module 'node:fs' {
  type Path = string | URL;
  export interface Dirent {
    readonly name: string;
    readonly parentPath: string;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export interface Stats {
    readonly size: number;
    readonly mtimeMs: number;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function existsSync(path: Path): boolean;
  export function mkdirSync(path: Path, options?: { recursive?: boolean }): string | undefined;
  export function mkdtempSync(prefix: string): string;
  export function readFileSync(path: Path): Buffer;
  export function readFileSync(path: Path, encoding: BufferEncoding | { encoding: BufferEncoding }): string;
  export function readdirSync(path: Path, options?: { recursive?: boolean; withFileTypes?: false }): string[];
  export function readdirSync(path: Path, options: { recursive?: boolean; withFileTypes: true }): Dirent[];
  export function rmSync(path: Path, options?: { recursive?: boolean; force?: boolean }): void;
  export function statSync(path: Path): Stats;
  export function writeFileSync(path: Path, data: string | Uint8Array, encoding?: BufferEncoding): void;
  export function appendFileSync(path: string | URL, data: string): void;
}

declare module 'node:fs/promises' {
  type Path = string | URL;
  export function mkdir(path: Path, options?: { recursive?: boolean }): Promise<string | undefined>;
  export function readFile(path: Path): Promise<Buffer>;
  export function readFile(path: Path, encoding: BufferEncoding | { encoding: BufferEncoding }): Promise<string>;
  export function readdir(path: Path, options?: { recursive?: boolean }): Promise<string[]>;
  export function rm(path: Path, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function writeFile(path: Path, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void>;
}

declare module 'node:path' {
  export const sep: string;
  export function basename(path: string, suffix?: string): string;
  export function dirname(path: string): string;
  export function extname(path: string): string;
  export function join(...parts: string[]): string;
  export function relative(from: string, to: string): string;
  export function resolve(...parts: string[]): string;
}

declare module 'node:os' {
  export function tmpdir(): string;
  export function homedir(): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}

declare module 'node:zlib' {
  export function deflateSync(data: Uint8Array): Buffer;
  export function inflateSync(data: Uint8Array): Buffer;
  export function crc32(data: Uint8Array | string, value?: number): number;
}

declare module 'node:timers/promises' {
  export function setTimeout<T = void>(delay?: number, value?: T): Promise<T>;
}

declare module 'node:child_process' {
  export function spawnSync(
    command: string,
    args?: readonly string[],
    options?: { cwd?: string | URL; encoding?: BufferEncoding; env?: Record<string, string | undefined> },
  ): { status: number | null; stdout: string; stderr: string; error?: Error };
}

declare module 'node:http' {
  export interface IncomingMessage extends AsyncIterable<Buffer> {
    readonly method?: string;
    readonly url?: string;
    readonly headers: Record<string, string | string[] | undefined>;
  }
  export interface ServerResponse {
    statusCode: number;
    setHeader(name: string, value: string): this;
    writeHead(status: number, headers?: Record<string, string>): this;
    write(data: string | Uint8Array): boolean;
    end(data?: string | Uint8Array): this;
  }
  export interface Server {
    listen(port: number, host?: string, callback?: () => void): this;
    address(): { port: number; address: string } | string | null;
    close(callback?: () => void): this;
  }
  export function createServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Server;
}
