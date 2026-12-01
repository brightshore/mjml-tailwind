// Builds what the .NET harness loads, into js/out/:
//   - lightningcss.iife.js   lightningcss-wasm's browser build as one classic script (as test/portable.test.ts does)
//   - cheerio-slim.iife.js   cheerio/slim as a classic script: mjml-browser expects a global `cheerio`
//   - mjml-browser.js        mjml-browser@6.0.0-alpha.1, unchanged
//   - mjml-tailwind-sidecar[-native]  the sidecar compiled by `bun build --compile` (when Bun is installed;
//                            -native also needs this platform's lightningcss addon)
//   - expected/<config>/<case>.*  the reference outputs, from `node dist/cli.mjs` (stdin in, stdout out)
//   - cases.json             every case: input, config, and where its expected outputs are
// Needs `npm install` and `npm run build` at the repo root, and `npm install` here.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const experiment = resolve(here, '..');
const out = join(here, 'out');
const cli = join(root, 'dist/cli.mjs');
const require = createRequire(join(root, 'package.json'));
const { rolldown } = require('rolldown');

if (!existsSync(cli)) throw new Error('dist/ is missing: run `npm run build` at the repo root first.');
mkdirSync(out, { recursive: true });

async function iife(input, name, file, platform) {
  const build = await rolldown({ input, platform, logLevel: 'silent' });
  const { output } = await build.generate({ format: 'iife', name });
  writeFileSync(join(out, file), output[0].code);
}

const wasmPath = require.resolve('lightningcss-wasm/lightningcss_node.wasm');
await iife(join(dirname(wasmPath), 'index.mjs'), 'lightningcss', 'lightningcss.iife.js', 'neutral');
writeFileSync(join(out, 'cheerio-entry.mjs'), "export * from 'cheerio/slim';\n");
await iife(join(out, 'cheerio-entry.mjs'), 'cheerio', 'cheerio-slim.iife.js', 'browser');
copyFileSync(join(here, 'node_modules/mjml-browser/lib/index.js'), join(out, 'mjml-browser.js'));

/**
 * This machine's lightningcss native addon, named the way lightningcss/node/index.js finds it
 * (lightningcss-darwin-arm64, lightningcss-linux-x64-gnu...), or undefined when it isn't installed.
 */
function nativeAddon() {
  const parts = [process.platform, process.arch];
  if (process.platform === 'linux') {
    const { MUSL, familySync } = require('detect-libc');
    parts.push(familySync() === MUSL ? 'musl' : process.arch === 'arm' ? 'gnueabihf' : 'gnu');
  } else if (process.platform === 'win32') parts.push('msvc');
  try {
    return require.resolve(`lightningcss-${parts.join('-')}/lightningcss.${parts.join('-')}.node`);
  } catch {
    return undefined;
  }
}

// The sidecar as single-file binaries, when Bun is installed (see sidecar-bun*.mjs). Bun embeds a
// .node file only when it is imported by a literal path, so the native build imports this
// machine's addon through a generated module.
const sidecars = [['sidecar-bun.mjs', 'mjml-tailwind-sidecar']];
const addon = nativeAddon();
if (addon) {
  writeFileSync(join(out, 'lightningcss-native.mjs'), `export { default } from ${JSON.stringify(addon)};\n`);
  sidecars.push(['sidecar-bun-native.mjs', 'mjml-tailwind-sidecar-native']);
} else {
  console.log(
    `no lightningcss native addon for ${process.platform}-${process.arch}: skipping mjml-tailwind-sidecar-native`,
  );
}
for (const [entry, binary] of sidecars) {
  const r = spawnSync('bun', ['build', '--compile', '--minify', entry, '--outfile', join(out, binary)], {
    cwd: here,
    encoding: 'utf8',
  });
  if (r.error) console.log(`bun not found: skipping ${binary}`);
  else if (r.status !== 0) throw new Error(`bun build ${entry} failed:\n${r.stderr}`);
}

const inputs = [
  ...readdirSync(join(root, 'examples'))
    .filter((f) => f.endsWith('.mjml') && !f.endsWith('.out.mjml'))
    .map((f) => join(root, 'examples', f)),
  ...readdirSync(join(experiment, 'corpus'))
    .filter((f) => f.endsWith('.mjml'))
    .map((f) => join(experiment, 'corpus', f)),
];
const configs = {
  none: null,
  theme: join(root, 'examples/mjml-tailwind.config.json'),
  'theme-plugin': join(experiment, 'corpus/theme-plugin.config.json'),
};

function runCli(source, configPath, html) {
  const args = [cli, ...(configPath ? ['--config', configPath] : []), ...(html ? ['--html'] : [])];
  const r = spawnSync(process.execPath, args, { input: source, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, exit: r.status };
}

const cases = [];
for (const [config, configPath] of Object.entries(configs)) {
  const dir = join(out, 'expected', config);
  mkdirSync(dir, { recursive: true });
  for (const input of inputs) {
    const name = basename(input, '.mjml');
    const source = readFileSync(input, 'utf8');
    const t = runCli(source, configPath, false);
    const files = { mjml: `${name}.mjml`, stderr: `${name}.stderr.txt` };
    writeFileSync(join(dir, files.mjml), t.stdout);
    writeFileSync(join(dir, files.stderr), t.stderr);
    if (t.exit === 0) {
      const h = runCli(source, configPath, true);
      if (h.exit !== 0) throw new Error(`--html failed for ${config}/${name}: ${h.stderr}`);
      files.html = `${name}.html`;
      writeFileSync(join(dir, files.html), h.stdout);
    }
    cases.push({
      name,
      config,
      input: relative(experiment, input),
      configPath: configPath && relative(experiment, configPath),
      exit: t.exit,
      expected: Object.fromEntries(
        Object.entries(files).map(([k, f]) => [k, relative(experiment, join(dir, f))]),
      ),
    });
  }
}
writeFileSync(join(out, 'cases.json'), `${JSON.stringify(cases, null, 2)}\n`);
console.log(
  `${cases.length} cases, ${cases.filter((c) => c.exit === 0).length} transform cleanly (those also have HTML)`,
);
