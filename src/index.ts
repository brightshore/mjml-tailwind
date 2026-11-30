// Node entry: the core with native lightningcss, and @import/@plugin/@config resolved from disk.

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as lightningcss from 'lightningcss';
import {
  createMjmlTailwind as createCore,
  type LightningCssLike,
  type LoadModule,
  type LoadStylesheet,
  type MjmlTailwind,
  type MjmlTailwindOptions,
  type TransformResult,
} from './core/index.js';

export * from './core/index.js';

const ownRequire = createRequire(import.meta.url);

const nativeLightningCss: LightningCssLike = {
  transform: (options) => lightningcss.transform({ ...options, code: Buffer.from(options.code) } as never),
};

function resolveFrom(id: string, base: string, style: boolean): string {
  if (id.startsWith('.') || isAbsolute(id)) return resolve(base, id);
  if (id === 'tailwindcss' && style) return ownRequire.resolve('tailwindcss/index.css');
  if (id.startsWith('tailwindcss/')) return ownRequire.resolve(id);
  const require = createRequire(join(base, 'noop.js'));
  try {
    return require.resolve(id);
  } catch (error) {
    if (!style) throw error;
    // CSS packages often point at their stylesheet through a "style" field rather than "main".
    const pkgPath = require.resolve(`${id}/package.json`);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { style?: string; exports?: unknown };
    const exported = (pkg.exports as Record<string, { style?: string }> | undefined)?.['.']?.style;
    return join(dirname(pkgPath), exported ?? pkg.style ?? 'index.css');
  }
}

export const loadStylesheet: LoadStylesheet = async (id, base) => {
  const path = resolveFrom(id, base, true);
  return { path, base: dirname(path), content: await readFile(path, 'utf8') };
};

export const loadModule: LoadModule = async (id, base) => {
  const path = resolveFrom(id, base, false);
  const mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
  return { path, base: dirname(path), module: mod.default ?? mod };
};

function withNodeDefaults(options: MjmlTailwindOptions): MjmlTailwindOptions {
  return {
    ...options,
    base: options.base ?? process.cwd(),
    lightningcss: options.lightningcss ?? nativeLightningCss,
    loadStylesheet: options.loadStylesheet ?? loadStylesheet,
    loadModule: options.loadModule ?? loadModule,
  };
}

export function createMjmlTailwind(options: MjmlTailwindOptions = {}): Promise<MjmlTailwind> {
  return createCore(withNodeDefaults(options));
}

export async function tailwindToMjml(
  source: string,
  options: MjmlTailwindOptions = {},
): Promise<TransformResult> {
  return (await createMjmlTailwind(options)).transform(source);
}
