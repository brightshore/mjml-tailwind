// Node entry: the core with native lightningcss, and @import/@plugin/@config resolved from disk.

import { existsSync, readFileSync } from 'node:fs';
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

/** `@scope/pkg/sub/path.css` → the package name and `./sub/path.css`. */
function splitSpecifier(id: string): { name: string; subpath: string } {
  const parts = id.split('/');
  const size = id.startsWith('@') ? 2 : 1;
  const rest = parts.slice(size).join('/');
  return { name: parts.slice(0, size).join('/'), subpath: rest ? `./${rest}` : '.' };
}

/** The package's folder, looking in node_modules from `base` upward. */
function findPackage(name: string, base: string): string | undefined {
  let dir = resolve(base);
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * A package.json `exports` target for these conditions, in the order the package lists them. A
 * bare path outside any condition is the default target, so it only counts when `default` is asked
 * for.
 */
function exportTarget(target: unknown, conditions: readonly string[], matched = false): string | undefined {
  if (typeof target === 'string') return matched || conditions.includes('default') ? target : undefined;
  if (Array.isArray(target)) {
    for (const t of target) {
      const found = exportTarget(t, conditions, matched);
      if (found) return found;
    }
    return undefined;
  }
  if (target && typeof target === 'object') {
    for (const [key, value] of Object.entries(target)) {
      if (!conditions.includes(key)) continue;
      const found = exportTarget(value, conditions, true);
      if (found) return found;
    }
  }
  return undefined;
}

function resolveExports(
  exportsField: unknown,
  subpath: string,
  conditions: readonly string[],
): string | undefined {
  const map = exportsField as Record<string, unknown> | string | unknown[] | null | undefined;
  if (!map) return undefined;
  const bySubpath =
    typeof map === 'object' && !Array.isArray(map) && Object.keys(map).some((k) => k.startsWith('.'));
  if (!bySubpath) return subpath === '.' ? exportTarget(map, conditions) : undefined;
  const entries = map as Record<string, unknown>;
  if (subpath in entries) return exportTarget(entries[subpath], conditions);
  for (const [pattern, target] of Object.entries(entries)) {
    const star = pattern.indexOf('*');
    if (star < 0 || !subpath.startsWith(pattern.slice(0, star)) || !subpath.endsWith(pattern.slice(star + 1)))
      continue;
    const match = subpath.slice(star, subpath.length - (pattern.length - star - 1));
    return exportTarget(target, conditions)?.replace('*', match);
  }
  return undefined;
}

const MODULE_CONDITIONS = ['import', 'node', 'default'] as const;

/**
 * Resolves `@import` stylesheets and `@plugin`/`@config` modules from `base`. Stylesheets prefer a
 * package's `style` export condition and `style` field over its JavaScript `main`; modules use
 * import conditions, so ESM-only plugin packages resolve. Packages without `exports` fall back to
 * Node's resolver.
 */
function resolveFrom(id: string, base: string, style: boolean): string {
  if (id.startsWith('.') || isAbsolute(id)) return resolve(base, id);
  if (id === 'tailwindcss' && style) return ownRequire.resolve('tailwindcss/index.css');
  if (id.startsWith('tailwindcss/')) return ownRequire.resolve(id);
  const { name, subpath } = splitSpecifier(id);
  const dir = findPackage(name, base);
  if (dir) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      exports?: unknown;
      style?: string;
    };
    if (style) {
      // The style export condition, then the style field, before any JavaScript default.
      const styled = resolveExports(pkg.exports, subpath, ['style']);
      if (styled) return join(dir, styled);
      if (subpath === '.' && pkg.style) return join(dir, pkg.style);
      const fallback = resolveExports(pkg.exports, subpath, ['default']);
      if (fallback) return join(dir, fallback);
      if (subpath === '.' && !pkg.exports) return join(dir, 'index.css');
      if (!pkg.exports) return join(dir, subpath);
    } else {
      const target = resolveExports(pkg.exports, subpath, MODULE_CONDITIONS);
      if (target) return join(dir, target);
    }
  }
  return createRequire(join(base, 'noop.js')).resolve(id);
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
