import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'tsdown';

const require = createRequire(import.meta.url);
const STYLESHEETS_ID = 'virtual:tailwind-stylesheets';

/** Tailwind's theme.css and utilities.css as strings, for the portable bundle. */
const tailwindStylesheets = {
  name: 'tailwind-stylesheets',
  resolveId(id: string) {
    return id === STYLESHEETS_ID ? `\0${STYLESHEETS_ID}` : null;
  },
  load(id: string) {
    if (id !== `\0${STYLESHEETS_ID}`) return null;
    const read = (name: string) =>
      JSON.stringify(readFileSync(require.resolve(`tailwindcss/${name}`), 'utf8'));
    return `export const theme = ${read('theme.css')};\nexport const utilities = ${read('utilities.css')};\n`;
  },
};

export default defineConfig([
  {
    // Library entries: dependencies stay external so apps share one Tailwind.
    entry: { index: 'src/index.ts', core: 'src/core/index.ts', cli: 'src/cli.ts' },
    format: 'esm',
    platform: 'node',
    target: 'node22',
    dts: true,
    clean: true,
  },
  {
    // Self-contained bundle for JavaScript engines without Node (an embedded V8, a browser):
    // Tailwind and its stylesheets are bundled in; lightningcss-wasm is passed in by the host.
    entry: { portable: 'src/portable.ts' },
    format: ['esm', 'iife'],
    globalName: 'MjmlTailwind',
    platform: 'neutral',
    target: 'es2022',
    dts: false,
    clean: false,
    deps: { alwaysBundle: [/.*/] },
    plugins: [tailwindStylesheets],
  },
]);
