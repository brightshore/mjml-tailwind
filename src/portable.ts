// The self-contained build for JavaScript engines without Node (an embedded V8, a browser):
// shims first, then the core with Tailwind's stylesheets bundled in. The host passes an
// initialized lightningcss-wasm as `lightningcss`.

import './shims.js';
import { theme, utilities } from 'virtual:tailwind-stylesheets';
import {
  createMjmlTailwind as createCore,
  type MjmlTailwind,
  type MjmlTailwindOptions,
  type TransformResult,
} from './core/index.js';

export * from './core/index.js';
export { installShims } from './shims.js';

export function createMjmlTailwind(options: MjmlTailwindOptions = {}): Promise<MjmlTailwind> {
  return createCore({ tailwindStylesheets: { theme, utilities }, ...options });
}

export async function tailwindToMjml(
  source: string,
  options: MjmlTailwindOptions = {},
): Promise<TransformResult> {
  return (await createMjmlTailwind(options)).transform(source);
}
