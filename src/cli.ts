#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createMjmlTailwind, formatDiagnostic, type MjmlTailwindOptions } from './index.js';
import { claimStdout, serve } from './serve.js';

const HELP = `mjml-tailwind: rewrite Tailwind classes in MJML templates into MJML attributes.

Usage:
  mjml-tailwind [input.mjml] [options]     rewrite a template (stdin when no input)
  mjml-tailwind theme [options]            print the theme CSS for editor IntelliSense
  mjml-tailwind serve [options]            answer JSON requests on stdin, one per line, until it
                                           closes (protocol in the README; takes -c, --no-auto-dark
                                           and --strict)

Options:
  -o, --output <file>    write to a file instead of stdout
  -c, --config <file>    options file: .json, .js or .mjs (same shape as the API options)
      --html             render the result to HTML with mjml (needs the mjml package)
      --no-auto-dark     don't give theme colors their dark twin automatically
      --strict           treat warnings as errors
  -h, --help             show this help
  -v, --version          print the version

Diagnostics go to stderr as file:line:col severity code message. The exit code is 1 when there
is an error (or, with --strict, a warning).
`;

async function loadConfig(path: string | undefined): Promise<MjmlTailwindOptions> {
  if (!path) return {};
  const full = resolve(path);
  const options: MjmlTailwindOptions = full.endsWith('.json')
    ? JSON.parse(await readFile(full, 'utf8'))
    : ((await import(pathToFileURL(full).href)) as { default: MjmlTailwindOptions }).default;
  return {
    base: dirname(full),
    ...options,
    ...(options.base ? { base: resolve(dirname(full), options.base) } : {}),
  };
}

async function readVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      config: { type: 'string', short: 'c' },
      html: { type: 'boolean' },
      'no-auto-dark': { type: 'boolean' },
      strict: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${await readVersion()}\n`);
    return 0;
  }
  if (positionals[0] === 'serve') {
    if (positionals.length > 1 || values.output || values.html)
      throw new Error('serve takes no input file, -o or --html: requests carry the source and "html"');
    const writeProtocol = claimStdout();
    const options = await loadConfig(values.config);
    if (values['no-auto-dark']) options.autoDark = false;
    await serve({ ...options, strict: values.strict, version: await readVersion() }, writeProtocol);
    return 0;
  }
  const options = await loadConfig(values.config);
  if (values['no-auto-dark']) options.autoDark = false;
  const write = async (text: string) => {
    if (values.output) await writeFile(values.output, text);
    else process.stdout.write(text);
  };

  const tw = await createMjmlTailwind(options);
  if (positionals[0] === 'theme') {
    await write(tw.themeCss());
    return 0;
  }

  const input = positionals[0];
  const source = input ? await readFile(input, 'utf8') : await readStdin();
  const result = await tw.transform(source, { filename: input ?? '<stdin>' });
  for (const d of result.diagnostics) process.stderr.write(`${formatDiagnostic(d)}\n`);
  const failed = result.diagnostics.some(
    (d) => d.severity === 'error' || (values.strict && d.severity === 'warning'),
  );
  if (failed) return 1;

  if (values.html) {
    let mjml2html: typeof import('mjml').default;
    try {
      mjml2html = (await import('mjml')).default;
    } catch {
      process.stderr.write('--html needs the mjml package: npm install mjml@6.0.0-alpha.1\n');
      return 1;
    }
    const out = await mjml2html(result.mjml, { validationLevel: 'strict', filePath: input });
    await write(out.html);
    return 0;
  }
  await write(result.mjml);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
