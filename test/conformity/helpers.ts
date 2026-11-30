// Shared helpers for the conformity tests: our lowered declarations (after Tailwind and the
// email-safe lowering, before MJML attribute mapping) in the shape React Email and Maizzle use.

import * as lightningcss from 'lightningcss';
import type { Decl } from '../../src/core/css.js';
import type { LightningCssLike, LoweredClasses, MjmlTailwindOptions } from '../../src/index.js';
import { tw } from '../helpers.js';

export const lc: LightningCssLike = {
  transform: (options) => lightningcss.transform({ ...options, code: Buffer.from(options.code) } as never),
};

/** Lowered declarations for one element's classes. */
export async function lowered(classes: string, options: MjmlTailwindOptions = {}): Promise<LoweredClasses> {
  return (await tw(options)).lower(classes);
}

/** `{ 'font-size': '14px' }`, last declaration of each property winning, `!important` kept in the value. */
export function styleObject(decls: Decl[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of decls) out[d.prop] = d.value + (d.important ? ' !important' : '');
  return out;
}

/** The base (inlinable) declarations of a class list as a style object. */
export async function inlineStyle(
  classes: string,
  options: MjmlTailwindOptions = {},
): Promise<Record<string, string>> {
  return styleObject((await lowered(classes, options)).base);
}
