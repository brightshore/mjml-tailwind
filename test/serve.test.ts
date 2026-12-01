import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { formatDiagnostic, tailwindToMjml } from '../src/index.js';
import { MAX_QUEUED, MAX_QUEUED_BYTES, RequestQueue, TOO_LARGE } from '../src/serve.js';

const cli = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const MiB = 1024 * 1024;

// biome-ignore lint/suspicious/noExplicitAny: responses are checked field by field
type Line = Record<string, any>;

interface Server {
  child: ChildProcessWithoutNullStreams;
  /** The next stdout line, parsed; rejects if the process exits first. */
  next: () => Promise<Line>;
  send: (request: Line | string) => void;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderr: () => string;
}

const servers: Server[] = [];
let dir: string;

function start(args: string[] = [], cwd?: string): Server {
  const child = spawn(process.execPath, [cli, 'serve', ...args], { cwd });
  const lines: string[] = [];
  const waiters: { resolve: (line: string) => void; reject: (error: Error) => void }[] = [];
  let pending = '';
  let stderr = '';
  let done = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text: string) => {
    pending += text;
    for (let i = pending.indexOf('\n'); i >= 0; i = pending.indexOf('\n')) {
      const line = pending.slice(0, i);
      pending = pending.slice(i + 1);
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(line);
      else lines.push(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text: string) => {
    stderr += text;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on('exit', (code, signal) => {
      done = true;
      for (const waiter of waiters.splice(0))
        waiter.reject(new Error(`serve exited (${code ?? signal}) before answering. stderr:\n${stderr}`));
      resolve({ code, signal });
    }),
  );
  const server: Server = {
    child,
    next: () => {
      const line = lines.shift();
      if (line !== undefined) return Promise.resolve(JSON.parse(line));
      if (done) return Promise.reject(new Error(`serve exited. stderr:\n${stderr}`));
      return new Promise<string>((resolve, reject) => waiters.push({ resolve, reject })).then(
        (l) => JSON.parse(l) as Line,
      );
    },
    send: (request) =>
      child.stdin.write(`${typeof request === 'string' ? request : JSON.stringify(request)}\n`),
    exited,
    stderr: () => stderr,
  };
  servers.push(server);
  return server;
}

/** A started server, past its ready line. */
async function ready(args: string[] = [], cwd?: string): Promise<Server> {
  const server = start(args, cwd);
  expect(await server.next()).toMatchObject({ ready: true });
  return server;
}

const runCli = (args: string[], input: string, cwd?: string) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input, cwd });

const section = (classes: string, text = 'x') =>
  `<mjml><mj-body><mj-section class="${classes}"><mj-column><mj-text>${text}</mj-text></mj-column></mj-section></mj-body></mjml>`;

beforeAll(() => {
  if (!existsSync(cli)) throw new Error('dist/cli.mjs is missing: run `npm run build` first.');
  dir = mkdtempSync(join(tmpdir(), 'mjml-tailwind-serve-'));
  // A config whose relative `base` must resolve from its own folder, not from the working directory.
  mkdirSync(join(dir, 'project', 'styles'), { recursive: true });
  mkdirSync(join(dir, 'elsewhere'));
  writeFileSync(join(dir, 'project', 'styles', 'accent.css'), '@theme { --color-accent: #123456; }\n');
  writeFileSync(
    join(dir, 'project', 'mjml-tailwind.config.json'),
    JSON.stringify({
      base: './styles',
      css: '@import "./accent.css";',
      theme: {
        colors: { brand: { light: '#0a7c5c', dark: '#34d399' }, ink: '#111827' },
        fonts: { body: '"Helvetica Neue", Arial, sans-serif' },
      },
    }),
  );
});
afterEach(() => {
  for (const server of servers.splice(0)) if (server.child.exitCode === null) server.child.kill('SIGKILL');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('serve', () => {
  it('prints one ready line first, with the version', async () => {
    const server = start();
    expect(await server.next()).toEqual({
      ready: true,
      version,
      protocol: 1,
      maxRequestBytes: MAX_REQUEST_BYTES,
    });
  });

  it('keeps stdout for the protocol: a config or plugin logging while it loads goes to stderr', async () => {
    writeFileSync(
      join(dir, 'noisy.mjs'),
      "console.log('noise from a plugin');\nexport default function () {}\n",
    );
    writeFileSync(
      join(dir, 'noisy.config.mjs'),
      "console.log('noise from a config');\nexport default { css: '@plugin \"./noisy.mjs\";' };\n",
    );
    const server = start(['-c', join(dir, 'noisy.config.mjs')]);
    expect(await server.next()).toMatchObject({ ready: true });
    await expect.poll(server.stderr).toContain('noise from a config');
    await expect.poll(server.stderr).toContain('noise from a plugin');
  });

  it.each([[[]], [['--no-auto-dark']]])(
    'matches the one-off CLI byte for byte, with a relative base and theme options %j',
    async (flags) => {
      const cwd = join(dir, 'elsewhere');
      const args = ['-c', '../project/mjml-tailwind.config.json', ...flags];
      const source = `<mjml><mj-body><mj-section class="bg-accent p-4"><mj-column><mj-text class="text-ink font-body hover:underline">Hi</mj-text><mj-button class="bg-brand mobile:w-full">Go</mj-button></mj-column></mj-section></mj-body></mjml>`;
      const expected = runCli(args, source, cwd);
      expect(expected.status, expected.stderr).toBe(0);

      const server = await ready(args, cwd);
      server.send({ id: 'a', source, filename: '<stdin>' });
      const response = await server.next();
      expect(response).toMatchObject({ id: 'a', ok: true, mjml: expected.stdout });
      // The diagnostics are the ones the CLI prints to stderr: here, the hover: head rule.
      expect(response.diagnostics.map(formatDiagnostic).join('\n')).toBe(expected.stderr.trimEnd());
      expect(response.diagnostics).toMatchObject([{ code: 'head-style-fallback' }]);
      expect(response.mjml).toContain('background-color="#123456"');
      if (flags.length) expect(response.mjml).not.toContain('--dark');
      else expect(response.mjml).toContain('background-color--dark="#34d399"');
    },
  );

  it('renders HTML with "html": true, as the CLI does with --html', async () => {
    const source = section('bg-red-500');
    const expected = runCli(['--html'], source);
    expect(expected.status, expected.stderr).toBe(0);

    const server = await ready();
    server.send({ id: 1, source, html: true });
    const response = await server.next();
    expect(response).toEqual({ id: 1, ok: true, html: expected.stdout, diagnostics: [] });
    expect(response.html).toContain('background:#fb2c36');
  });

  it('returns the API diagnostics, with ok following the CLI exit code rule', async () => {
    const warn =
      '<mjml><mj-body><mj-section background-color="#000000" class="bg-white"><mj-column/></mj-section></mj-body></mjml>';
    const error = '<mjml>\n<mj-body>\n<mj-text class="text-nope">x</mj-text>\n</mj-body>\n</mjml>';
    const apiWarn = await tailwindToMjml(warn, { filename: 'warn.mjml' });
    const apiError = await tailwindToMjml(error, { filename: 'bad.mjml' });
    expect(apiWarn.diagnostics.map((d) => d.severity)).toEqual(['warning']);

    const lenient = await ready();
    lenient.send({ id: 'w', source: warn, filename: 'warn.mjml' });
    expect(await lenient.next()).toEqual({
      id: 'w',
      ok: true,
      mjml: apiWarn.mjml,
      diagnostics: apiWarn.diagnostics,
    });
    // A failed request isn't rendered: its MJML comes back as it is.
    lenient.send({ id: 'e', source: error, filename: 'bad.mjml', html: true });
    expect(await lenient.next()).toEqual({
      id: 'e',
      ok: false,
      mjml: apiError.mjml,
      diagnostics: apiError.diagnostics,
    });

    const strict = await ready(['--strict']);
    strict.send({ id: 'w', source: warn, filename: 'warn.mjml' });
    expect(await strict.next()).toMatchObject({ id: 'w', ok: false, diagnostics: apiWarn.diagnostics });
  });

  it('answers bad requests with an error response and keeps serving', async () => {
    const server = await ready();
    const errorOf = async (request: Line | string) => {
      server.send(request);
      const response = await server.next();
      expect(response.ok).toBe(false);
      return response;
    };
    expect(await errorOf('{"id": 1, "source": ')).toMatchObject({
      id: null,
      error: { code: 'invalid-json' },
      diagnostics: [],
    });
    expect(await errorOf('[1]')).toMatchObject({ id: null, error: { code: 'invalid-request' } });
    expect(await errorOf({ id: 2, source: 'x', theme: {} })).toEqual({
      id: 2,
      ok: false,
      error: { code: 'invalid-request', message: 'unknown field: theme' },
      diagnostics: [],
    });
    expect(await errorOf({ id: 3 })).toMatchObject({ id: 3, error: { code: 'invalid-request' } });
    expect(await errorOf({ source: 'x' })).toMatchObject({ id: null, error: { code: 'invalid-request' } });
    expect(await errorOf({ id: 4, source: 'x', html: 'yes' })).toMatchObject({
      id: 4,
      error: { code: 'invalid-request', message: '"html" must be a boolean' },
    });

    server.send({ id: 5, source: section('bg-white') });
    expect(await server.next()).toMatchObject({ id: 5, ok: true });
  });

  it('rejects a line over the size limit without holding it, then keeps serving', async () => {
    const server = await ready();
    server.child.stdin.write(`{"id": 1, "source": "${'x'.repeat(MAX_REQUEST_BYTES)}"}\n`);
    server.send({ id: 2, source: section('bg-white') });
    expect(await server.next()).toMatchObject({
      id: null,
      ok: false,
      error: { code: 'request-too-large' },
    });
    expect(await server.next()).toMatchObject({ id: 2, ok: true });
  });

  it('matches every pipelined request back by id', async () => {
    const colors = { red: '#fb2c36', blue: '#3080ff', green: '#00c758', amber: '#f99c00', pink: '#f6339a' };
    const server = await ready();
    // A slow render first, then transforms, all written before any response is read.
    server.send({ id: 'render', source: section('bg-red-500'), html: true });
    for (const name of Object.keys(colors)) server.send({ id: name, source: section(`bg-${name}-500`) });

    const responses = new Map<string, Line>();
    for (let i = 0; i <= Object.keys(colors).length; i++) {
      const response = await server.next();
      responses.set(response.id, response);
    }
    expect(responses.get('render')).toMatchObject({ ok: true });
    expect(responses.get('render')?.html).toContain('background:#fb2c36');
    for (const [name, hex] of Object.entries(colors)) {
      expect(responses.get(name)).toMatchObject({ ok: true });
      expect(responses.get(name)?.mjml).toContain(`background-color="${hex}"`);
    }
  });

  it('answers in request order, error responses included', async () => {
    const server = await ready();
    server.send({ id: 'render', source: section('bg-red-500'), html: true });
    server.send('not json');
    server.send('');
    server.send({ id: 1, source: section('bg-white') });
    server.send({ id: 2, source: 'x', extra: true });
    server.send({ id: 3, source: section('bg-black') });
    const order = [];
    for (let i = 0; i < 5; i++) {
      const response = await server.next();
      order.push([response.id, response.error?.code ?? 'ok']);
    }
    expect(order).toEqual([
      ['render', 'ok'],
      [null, 'invalid-json'],
      [1, 'ok'],
      [2, 'invalid-request'],
      [3, 'ok'],
    ]);
  });

  it('exits 0 when stdin closes, after answering every request', async () => {
    const server = await ready();
    server.send({ id: 1, source: section('bg-white'), html: true });
    server.send({ id: 2, source: section('bg-black') });
    server.child.stdin.end(`{"id": 3, "source": ${JSON.stringify(section('bg-white'))}}`); // no final newline
    expect((await server.next()).id).toBe(1);
    expect((await server.next()).id).toBe(2);
    expect((await server.next()).id).toBe(3);
    expect(await server.exited).toEqual({ code: 0, signal: null });
  });

  it('exits 0 on SIGTERM', async () => {
    const server = await ready();
    server.child.kill('SIGTERM');
    expect(await server.exited).toEqual({ code: 0, signal: null });
  });

  it('exits 1 without a ready line when the config is broken', async () => {
    const config = join(dir, 'broken.json');
    writeFileSync(config, JSON.stringify({ css: '@import "./missing.css";' }));
    const server = start(['-c', config]);
    expect(await server.exited).toEqual({ code: 1, signal: null });
    await expect(server.next()).rejects.toThrow();
    expect(server.stderr()).not.toBe('');
  });
});

describe('serve backpressure', () => {
  it('pauses reading at 64 queued requests', () => {
    const queue = new RequestQueue();
    for (let i = 1; i < MAX_QUEUED; i++) queue.push('{}', 2);
    expect(queue.full).toBe(false);
    queue.push(TOO_LARGE, 0);
    expect(queue.full).toBe(true);
    queue.shift();
    expect(queue.full).toBe(false);
  });

  it('pauses reading above 16 MiB of queued requests, and resumes as they are answered', () => {
    expect(MAX_QUEUED_BYTES).toBe(16 * MiB);
    const queue = new RequestQueue();
    queue.push('a', 8 * MiB);
    queue.push('b', 8 * MiB);
    expect(queue.full).toBe(false);
    queue.push('c', 1);
    expect(queue.full).toBe(true);
    expect(queue.shift()).toBe('a');
    expect(queue.full).toBe(false);
    queue.clear();
    expect(queue.shift()).toBeUndefined();
  });

  it('always accepts a lone request at the line limit', () => {
    const queue = new RequestQueue();
    queue.push('x', MAX_REQUEST_BYTES);
    expect(queue.full).toBe(false);
  });
});
