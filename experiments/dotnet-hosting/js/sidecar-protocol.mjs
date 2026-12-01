// The sidecar's newline-delimited JSON protocol over stdin/stdout, shared by sidecar.mjs (Node,
// native lightningcss) and sidecar-bun.mjs (one compiled binary, lightningcss-wasm).
//
//   request:  {"id": 1, "source": "<mjml>...", "html": false}
//   response: {"id": 1, "mjml": "...", "diagnostics": ["<stdin>:1:2 error ..."], "failed": false, "html": "..."}
//             {"id": 1, "error": "message"}            (an exception, not a template problem)
//
// Requests are handled concurrently and answered as they finish, so the host matches by id.

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';

/** The options in a config file, with `base` resolved from the file's folder, as the CLI does. */
export async function loadOptions(configPath) {
  if (!configPath) return {};
  const dir = dirname(resolve(configPath));
  const options = JSON.parse(await readFile(configPath, 'utf8'));
  return { base: dir, ...options, ...(options.base ? { base: resolve(dir, options.base) } : {}) };
}

export function serve(tw, formatDiagnostic, loadMjml) {
  let mjml2html;
  async function handle(request) {
    const result = await tw.transform(request.source, { filename: '<stdin>' });
    const failed = result.diagnostics.some((d) => d.severity === 'error');
    const response = {
      id: request.id,
      mjml: result.mjml,
      diagnostics: result.diagnostics.map(formatDiagnostic),
      failed,
    };
    if (request.html && !failed) {
      mjml2html ??= await loadMjml();
      response.html = (await mjml2html(result.mjml, { validationLevel: 'strict' })).html;
    }
    return response;
  }

  const out = process.stdout;
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  rl.on('line', (line) => {
    if (!line) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch (error) {
      out.write(`${JSON.stringify({ id: -1, error: `bad request: ${error.message}` })}\n`);
      return;
    }
    handle(request).then(
      (response) => out.write(`${JSON.stringify(response)}\n`),
      (error) => out.write(`${JSON.stringify({ id: request.id, error: String(error?.stack ?? error) })}\n`),
    );
  });
  // The host closing stdin (or dying) ends the sidecar: no orphan outlives it.
  rl.on('close', () => process.exit(0));
  out.write(`${JSON.stringify({ ready: true, pid: process.pid })}\n`);
}
