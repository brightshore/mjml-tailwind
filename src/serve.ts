// `mjml-tailwind serve`: one long-lived process that compiles the Tailwind design once and answers
// newline-delimited JSON requests on stdin, one response line per request on stdout. The protocol
// is documented in README.md (CLI → Serving many templates).

import { createMjmlTailwind, type Diagnostic, type MjmlTailwindOptions } from './index.js';

/** The longest request line accepted, in bytes, newline excluded. */
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
/** Requests read but not yet answered; reading pauses at this many. */
export const MAX_QUEUED = 64;
/** Bytes of requests read but not yet answered; reading pauses above this. */
export const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const PROTOCOL = 1;
const REQUEST_FIELDS = new Set(['id', 'source', 'filename', 'html']);
export const TOO_LARGE = Symbol('too large');

type Queued = string | typeof TOO_LARGE;

/**
 * Requests read but not yet answered, and the backpressure rule for reading more: stdin pauses
 * while the queue is `full`, at MAX_QUEUED requests or above MAX_QUEUED_BYTES. A budget of twice the
 * line limit means a lone request of any accepted size never fills it.
 */
export class RequestQueue {
  private readonly items: { line: Queued; bytes: number }[] = [];
  private bytes = 0;

  push(line: Queued, bytes: number): void {
    this.items.push({ line, bytes });
    this.bytes += bytes;
  }

  shift(): Queued | undefined {
    const item = this.items.shift();
    if (item) this.bytes -= item.bytes;
    return item?.line;
  }

  clear(): void {
    this.items.length = 0;
    this.bytes = 0;
  }

  get full(): boolean {
    return this.items.length >= MAX_QUEUED || this.bytes > MAX_QUEUED_BYTES;
  }
}

type Id = string | number | null;
type ErrorCode =
  | 'invalid-json'
  | 'invalid-request'
  | 'request-too-large'
  | 'transform-failed'
  | 'mjml-missing'
  | 'render-failed';

interface Response {
  id: Id;
  ok: boolean;
  mjml?: string;
  html?: string;
  error?: { code: ErrorCode; message: string };
  diagnostics: Diagnostic[];
}

export interface ServeOptions extends MjmlTailwindOptions {
  /** Warnings make `ok` false, as they make the CLI exit 1. */
  strict?: boolean;
  version: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const failure = (id: Id, code: ErrorCode, text: string, diagnostics: Diagnostic[] = []): Response => ({
  id,
  ok: false,
  error: { code, message: text },
  diagnostics,
});

/** Why a parsed request is invalid, or undefined when it is valid. */
function invalid(request: Record<string, unknown>): string | undefined {
  const unknown = Object.keys(request).filter((key) => !REQUEST_FIELDS.has(key));
  if (unknown.length) return `unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`;
  if (typeof request.id !== 'string' && typeof request.id !== 'number')
    return '"id" must be a string or a number';
  if (typeof request.source !== 'string') return '"source" must be a string';
  if (request.filename !== undefined && typeof request.filename !== 'string')
    return '"filename" must be a string';
  if (request.html !== undefined && typeof request.html !== 'boolean') return '"html" must be a boolean';
  return undefined;
}

export type WriteProtocol = (line: string, done?: () => void) => boolean;

/**
 * Keeps stdout for the protocol alone: anything else that writes to it (console.log in a config
 * file or a plugin, mjml's warnings) goes to stderr. Call it before loading the config. Returns the
 * only writer left to stdout.
 */
export function claimStdout(): WriteProtocol {
  const stdout = process.stdout;
  const writeProtocol = stdout.write.bind(stdout) as WriteProtocol;
  stdout.write = process.stderr.write.bind(process.stderr) as typeof stdout.write;
  stdout.on('error', () => process.exit(1)); // the host stopped reading
  return writeProtocol;
}

/**
 * Runs until stdin closes (after answering every request read) or SIGTERM/SIGINT (at once), then
 * exits the process. Requests are handled one at a time, in the order they arrive.
 */
export async function serve(options: ServeOptions, writeProtocol: WriteProtocol): Promise<void> {
  const stdout = process.stdout;
  const { strict, version, ...tailwindOptions } = options;
  const tw = await createMjmlTailwind(tailwindOptions);

  type Render = typeof import('mjml').default;
  let mjml2html: Render | undefined;
  const loadMjml = async (): Promise<Render | undefined> => {
    try {
      mjml2html ??= (await import('mjml')).default;
    } catch {}
    return mjml2html;
  };

  async function respond(line: string | typeof TOO_LARGE): Promise<Response> {
    if (line === TOO_LARGE)
      return failure(null, 'request-too-large', `a request line may be at most ${MAX_REQUEST_BYTES} bytes`);
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch (error) {
      return failure(null, 'invalid-json', message(error));
    }
    if (!request || typeof request !== 'object' || Array.isArray(request))
      return failure(null, 'invalid-request', 'a request must be a JSON object');
    const fields = request as Record<string, unknown>;
    const id = typeof fields.id === 'string' || typeof fields.id === 'number' ? fields.id : null;
    const problem = invalid(fields);
    if (problem) return failure(id, 'invalid-request', problem);
    const { source, filename, html } = fields as { source: string; filename?: string; html?: boolean };

    let result: Awaited<ReturnType<typeof tw.transform>>;
    try {
      result = await tw.transform(source, filename === undefined ? {} : { filename });
    } catch (error) {
      return failure(id, 'transform-failed', message(error));
    }
    const { diagnostics } = result;
    const ok = !diagnostics.some((d) => d.severity === 'error' || (strict && d.severity === 'warning'));
    // As the CLI renders nothing when it would exit 1, a failed request returns its MJML unrendered.
    if (!html || !ok) return { id, ok, mjml: result.mjml, diagnostics };

    const render = await loadMjml();
    if (!render)
      return failure(
        id,
        'mjml-missing',
        '"html": true needs the mjml package: npm install mjml@6.0.0-alpha.1',
        diagnostics,
      );
    try {
      const out = await render(result.mjml, { validationLevel: 'strict', filePath: filename });
      return { id, ok, html: out.html, diagnostics };
    } catch (error) {
      return failure(id, 'render-failed', message(error), diagnostics);
    }
  }

  const stdin = process.stdin;
  const queue = new RequestQueue();
  let working = false;
  let ended = false;

  const exit = (code: number) => {
    // The empty write's callback runs once every response before it has been flushed.
    writeProtocol('', () => process.exit(code));
  };

  const send = (response: Response) =>
    new Promise<void>((done) => {
      if (writeProtocol(`${JSON.stringify(response)}\n`)) done();
      else stdout.once('drain', done);
    });

  async function work() {
    if (working) return;
    working = true;
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (stdin.isPaused() && !ended && !queue.full) stdin.resume();
      await send(await respond(next));
    }
    working = false;
    if (ended) exit(0);
  }

  const enqueue = (line: Queued, bytes: number) => {
    if (typeof line === 'string') {
      const text = line.endsWith('\r') ? line.slice(0, -1) : line;
      if (!text.trim()) return;
      queue.push(text, bytes);
    } else queue.push(line, 0);
    if (queue.full) stdin.pause();
    void work();
  };

  // Lines are cut from the raw bytes so a line over the limit is dropped as it streams in, never
  // held whole. Splitting on 0x0a is safe in UTF-8: it never occurs inside a multi-byte character.
  let parts: Buffer[] = [];
  let size = 0;
  let oversized = false;
  stdin.on('data', (chunk: Buffer) => {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (!oversized) {
        size += end - start;
        if (size > MAX_REQUEST_BYTES) {
          oversized = true;
          parts = [];
          enqueue(TOO_LARGE, 0);
        } else if (end > start) parts.push(chunk.subarray(start, end));
      }
      if (newline < 0) return;
      if (!oversized) enqueue(Buffer.concat(parts).toString('utf8'), size);
      parts = [];
      size = 0;
      oversized = false;
      start = newline + 1;
    }
  });
  stdin.on('end', () => {
    if (!oversized && size > 0) enqueue(Buffer.concat(parts).toString('utf8'), size);
    ended = true;
    if (!working) exit(0);
  });

  const stop = () => {
    // Stop reading and exit now: requests not yet answered get no response. Responses already
    // written get a moment to flush, but a host that stopped reading stdout can't hold the exit up.
    stdin.destroy();
    queue.clear();
    exit(0);
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  writeProtocol(
    `${JSON.stringify({ ready: true, version, protocol: PROTOCOL, maxRequestBytes: MAX_REQUEST_BYTES })}\n`,
  );
}
