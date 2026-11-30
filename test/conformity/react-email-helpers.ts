// Harness for the tests ported from React Email's Tailwind specs: feeds a raw stylesheet through
// the same lowering an element's classes go through (lightningcss, per-class rules, var()
// resolution, the email-safe second pass), in place of the Tailwind build.

import { type LoweredElement, lowerElements } from '../../src/core/transform.js';
import { lc } from './helpers.js';

/** Lowered declarations for each class list, as if Tailwind had produced `css` for them. */
export function lowerCssFor(css: string, classLists: string[][]): LoweredElement[] {
  return lowerElements(classLists, {
    design: { build: () => css },
    lightningcss: lc,
    darkTokens: new Map(),
    options: {},
  }).lowered;
}

/** Lowered declarations for one element carrying `classes`. */
export function lowerCss(css: string, classes: string): LoweredElement {
  return lowerCssFor(css, [classes.split(/\s+/).filter(Boolean)])[0] as LoweredElement;
}
