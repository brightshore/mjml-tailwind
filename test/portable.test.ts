// Runs the portable bundle in a bare V8 context: no Node globals, no require, no TextEncoder. It must
// produce exactly what the Node entry produces, with lightningcss-wasm in place of the native build.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { rolldown } from 'rolldown';
import { beforeAll, describe, expect, it } from 'vitest';
import { tw } from './helpers.js';

const require = createRequire(import.meta.url);
const bundlePath = new URL('../dist/portable.iife.js', import.meta.url);
const examples = new URL('../examples/', import.meta.url);
const wasmPath = require.resolve('lightningcss-wasm/lightningcss_node.wasm');
const config = JSON.parse(readFileSync(new URL('mjml-tailwind.config.json', examples), 'utf8'));

const snippets = [
  '<mjml><mj-body><mj-section class="bg-white p-6 max-sm:p-4"><mj-column><mj-text class="text-gray-900 dark:text-white text-[15px]/[22px] [mso-line-height-rule:exactly]">Hi <b class="font-bold hover:underline">{{ name }}</b></mj-text><mj-button href="{{ url }}" class="bg-brand/80 text-white !font-bold rounded-full px-8 py-3 hover:bg-red-600 sm:text-lg">Go</mj-button></mj-column></mj-section></mj-body></mjml>',
  '<mjml><mj-body><mj-section><mj-column><mj-text class="text-nope {{ x }}">x</mj-text><mj-text class="text-nope">y</mj-text></mj-column></mj-section></mj-body></mjml>',
];

type Run = (source: string) => Promise<{ mjml: string; diagnostics: unknown[] }>;
let runPortable: Run;
let bareGlobals: Record<string, string>;

beforeAll(async () => {
  if (!existsSync(bundlePath))
    throw new Error('dist/portable.iife.js is missing: run `npm run build` first.');

  // lightningcss-wasm as one classic script, the way a host without a module loader would load it.
  const build = await rolldown({
    // The package's browser build (its exports only offer the Node one to Node).
    input: join(dirname(wasmPath), 'index.mjs'),
    platform: 'neutral',
    logLevel: 'silent',
  });
  const { output } = await build.generate({ format: 'iife', name: 'lightningcss' });
  const lightningScript = (output[0] as { code: string }).code;

  const context = vm.createContext({});
  bareGlobals = vm.runInContext(
    `({ process: typeof process, require: typeof require, Buffer: typeof Buffer, TextEncoder: typeof TextEncoder,
        TextDecoder: typeof TextDecoder, structuredClone: typeof structuredClone, queueMicrotask: typeof queueMicrotask,
        crypto: typeof crypto, WebAssembly: typeof WebAssembly })`,
    context,
  );
  vm.runInContext(readFileSync(bundlePath, 'utf8'), context, { filename: 'portable.iife.js' });
  vm.runInContext(lightningScript, context, { filename: 'lightningcss-wasm.js' });
  context.wasmBytes = new Uint8Array(readFileSync(wasmPath));
  context.config = JSON.stringify(config);
  const ready = vm.runInContext(
    `(async () => {
      await lightningcss.default(Promise.resolve(wasmBytes));
      const tw = await MjmlTailwind.createMjmlTailwind({
        ...JSON.parse(config),
        lightningcss: { transform: lightningcss.transform },
      });
      globalThis.run = async (source) => JSON.stringify(await tw.transform(source));
    })()`,
    context,
  ) as Promise<void>;
  await ready;
  runPortable = async (source) => JSON.parse(await (context.run as (s: string) => Promise<string>)(source));
}, 30_000);

describe('portable bundle in a JavaScript context without Node', () => {
  it('starts from a context with no Node or web host APIs', () => {
    expect(bareGlobals).toEqual({
      process: 'undefined',
      require: 'undefined',
      Buffer: 'undefined',
      TextEncoder: 'undefined',
      TextDecoder: 'undefined',
      structuredClone: 'undefined',
      queueMicrotask: 'undefined',
      crypto: 'undefined',
      WebAssembly: 'object',
    });
  });

  const inputs = [
    ...readdirSync(examples)
      .filter((f) => f.endsWith('.mjml') && !f.endsWith('.out.mjml'))
      .map((f) => [`example ${f}`, readFileSync(new URL(f, examples), 'utf8')] as const),
    ...snippets.map((s, i) => [`snippet ${i + 1}`, s] as const),
  ];

  for (const [name, source] of inputs) {
    it(`gives the same result as the Node entry: ${name}`, async () => {
      const node = await (await tw(config)).transform(source);
      const portable = await runPortable(source);
      expect(portable.mjml).toBe(node.mjml);
      expect(portable.diagnostics).toEqual(node.diagnostics);
    });
  }
});

describe('portable entry point declarations', () => {
  it('exports installShims and the core API in the types package.json points at', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const types = readFileSync(new URL(`../${pkg.exports['./portable'].types}`, import.meta.url), 'utf8');
    for (const name of [
      'installShims',
      'createMjmlTailwind',
      'tailwindToMjml',
      'assertNoErrors',
      'MjmlTailwindError',
    ])
      expect(types).toMatch(new RegExp(`export (declare )?(function|class) ${name}\\b`));
  });
});
