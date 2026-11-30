// Ports Maizzle's tailwindcss transformer tests: Tailwind compilation, lightningcss lowering
// (nesting, oklch, color-mix, logical properties), var resolution and pruning, calc() folding and
// gradients. Upstream compiles <style> tags in an HTML document; we compile class lists, so each
// case goes through `lowered()` (raw CSS through the `css` option) or `transform` of an MJML doc.

import { describe, expect, it } from 'vitest';
import type { MjmlTailwindOptions } from '../../src/index.js';
import { doc, rewrite } from '../helpers.js';
import { lowered, styleObject } from './helpers.js';

const css = `
.parent { color: #123456; .child { color: #654321 } }
.logical { margin-inline: 10px; padding-block: 5px }
.pv-unused { color: #0000ff }
:root { --unused: #ff0000; --a: 1px; --b: 2px; --c: 3px; --mid: 2px; --top: var(--mid) }
:root { --brand-hex: #ff0000; --base: #0000ff; --alias: var(--base) }
.pv-used { color: var(--brand-hex) }
.pv-some { margin: var(--a) }
.pv-chain { color: var(--alias) }
.pv-plain { color: #123456; font-size: 16px }
.calc-keep { width: calc(100% - 20px) }
@media (max-width: 600px) { .mq { color: #123456 } }
`;

const options: MjmlTailwindOptions = { css };

async function base(classes: string, opts: MjmlTailwindOptions = options): Promise<Record<string, string>> {
  return styleObject((await lowered(classes, opts)).base);
}

// Upstream: src/tests/transformers/tailwindcss.test.ts
describe('maizzle tailwindcss', () => {
  describe('Tailwind CSS compilation', () => {
    it('compiles Tailwind utilities', async () => {
      expect(await base('text-red-500 font-bold mt-4 hidden')).toEqual({
        color: '#fb2c36',
        'font-weight': '700',
        'margin-top': '16px',
        display: 'none',
      });
    });

    it('compiles @theme block with custom tokens', async () => {
      // Upstream writes `@theme { --color-primary: #ff6600 }` in the <style>; ours is the theme option.
      expect(await base('text-primary', { theme: { colors: { primary: '#ff6600' } } })).toEqual({
        color: '#ff6600',
      });
      expect(await base('text-primary', { css: '@theme { --color-primary: #ff6600; }' })).toEqual({
        color: '#ff6600',
      });
    });

    it('leaves a document with no class attributes as it was', async () => {
      const source = doc('<mj-text>no classes</mj-text>');
      const { mjml, diagnostics } = await rewrite(source);
      expect(mjml).toBe(source);
      expect(diagnostics).toEqual([]);
    });
  });

  describe('lightningcss syntax lowering', () => {
    it('flattens CSS nesting to separate rules', async () => {
      const out = await lowered('parent', options);
      expect(styleObject(out.base)).toEqual({ color: '#123456' });
      expect(out.head).toEqual([
        {
          selector: '.parent .child',
          media: [],
          supports: [],
          declarations: [{ prop: 'color', value: '#654321', important: false }],
        },
      ]);
    });

    it('lowers oklch() to a hex fallback', async () => {
      expect(await base('text-[oklch(0.7_0.15_180)]')).toEqual({ color: '#00b8a1' });
    });

    it('resolves color-mix() to computed value', async () => {
      expect(await base('text-[color-mix(in_srgb,red_50%,blue)]')).toEqual({ color: '#800080' });
    });

    it('resolves color-mix() without leaving color-mix() behind', async () => {
      expect(JSON.stringify(await lowered('text-[color-mix(in_srgb,red_50%,blue)]', options))).not.toContain(
        'color-mix(',
      );
    });

    it('expands logical properties to physical properties', async () => {
      const expected = {
        'margin-left': '10px',
        'margin-right': '10px',
        'padding-top': '5px',
        'padding-bottom': '5px',
      };
      expect(await base('logical')).toEqual(expected);
      // Tailwind's own mx-/py- write margin-inline/padding-block.
      expect(await base('mx-[10px] py-[5px]')).toEqual(expected);
    });
  });

  describe('pruneVars', () => {
    it('removes an unused custom property', async () => {
      // Upstream: `color: #00f`; ours is six-digit hex.
      expect(await base('pv-unused')).toEqual({ color: '#0000ff' });
      expect(JSON.stringify(await lowered('pv-unused', options))).not.toContain('--unused');
    });

    it('keeps a custom property that is referenced via var()', async () => {
      expect(await base('pv-used')).toEqual({ color: '#ff0000' });
    });

    it('removes multiple unused custom properties', async () => {
      expect(await base('pv-some')).toEqual({ margin: '1px' });
      const out = JSON.stringify(await lowered('pv-some', options));
      expect(out).not.toContain('--b');
      expect(out).not.toContain('--c');
    });

    it('removes a custom property whose only reference is another unused var', async () => {
      const out = JSON.stringify(await lowered('pv-plain', options));
      expect(out).not.toContain('--mid');
      expect(out).not.toContain('--top');
    });

    it('keeps a chain of custom properties that are ultimately consumed', async () => {
      // Upstream: `color: #00f`; ours is six-digit hex.
      expect(await base('pv-chain')).toEqual({ color: '#0000ff' });
    });

    it('does not touch regular properties', async () => {
      expect(await base('pv-plain')).toEqual({ color: '#123456', 'font-size': '16px' });
    });
  });

  describe('calc() resolution', () => {
    it('unwraps fully resolved calc() values', async () => {
      // Upstream uses Maizzle's mso-padding-alt-* utilities; the same calc(var(--spacing) * n)
      // shape is behind Tailwind's p-* and m-*. Upstream writes `0px`; we get lightningcss's `0`.
      expect(await base('p-0')).toEqual({ padding: '0' });
      expect(await base('p-4')).toEqual({ padding: '16px' });
      expect(await base('m-3')).toEqual({ margin: '12px' });
      expect(JSON.stringify(await lowered('p-0 p-4 m-3', options))).not.toContain('calc(');
    });

    it('keeps calc() when the value cannot be resolved', async () => {
      expect(await base('calc-keep')).toEqual({ width: 'calc(100% - 20px)' });
      expect(await base('w-[calc(100%-20px)]')).toEqual({ width: 'calc(100% - 20px)' });
    });
  });

  describe('edge cases', () => {
    it('handles media queries', async () => {
      expect((await lowered('mq', options)).head).toEqual([
        {
          selector: '.mq',
          media: ['(max-width: 600px)'],
          supports: [],
          declarations: [{ prop: 'color', value: '#123456', important: false }],
        },
      ]);
    });
  });

  describe('gradients', () => {
    // Upstream also renames the element's classes to one generated gradient class and writes a
    // rule for it; we inline the declaration instead, so only the background-image value is
    // compared. Upstream omits the default 0%/100% stop positions; we keep lightningcss's explicit
    // ones, which mean the same.

    it('flattens a linear gradient into a single email-safe declaration', async () => {
      const out = await lowered('bg-linear-to-bl from-indigo-50 to-indigo-600', options);
      expect(styleObject(out.base)).toEqual({
        'background-image': 'linear-gradient(to bottom left, #eef2ff 0%, #4f39f6 100%)',
      });
      expect(JSON.stringify(out)).not.toContain('--tw-gradient');
    });

    it('resolves via stops and keeps declared colors', async () => {
      expect(await base('bg-linear-to-r from-red-500 via-yellow-400 to-green-600')).toEqual({
        'background-image': 'linear-gradient(to right, #fb2c36 0%, #fac800 50%, #00a544 100%)',
      });
    });

    it('defaults a missing stop to transparent', async () => {
      expect(await base('bg-linear-to-r from-indigo-500')).toEqual({
        'background-image': 'linear-gradient(to right, #625fff 0%, rgba(0, 0, 0, 0) 100%)',
      });
    });

    it('writes transparent stops (normalized like all colors)', async () => {
      expect(await base('bg-linear-to-r from-blue-500 to-transparent')).toEqual({
        'background-image': 'linear-gradient(to right, #3080ff 0%, rgba(0, 0, 0, 0) 100%)',
      });
    });

    it('supports angle directions', async () => {
      expect(await base('bg-linear-45 from-indigo-500 to-pink-500')).toEqual({
        'background-image': 'linear-gradient(45deg, #625fff 0%, #f6339a 100%)',
      });
    });

    it('strips the interpolation method from radial gradients', async () => {
      expect(await base('bg-radial from-red-500 to-green-600')).toEqual({
        'background-image': 'radial-gradient(#fb2c36 0%, #00a544 100%)',
      });
    });

    it('supports conic gradients with an angle', async () => {
      expect(await base('bg-conic-180 from-blue-500 to-pink-500')).toEqual({
        'background-image': 'conic-gradient(from 180deg, #3080ff 0%, #f6339a 100%)',
      });
    });

    it('keeps explicit non-default stop positions', async () => {
      expect(await base('bg-linear-to-r from-indigo-500 from-25% to-pink-500 to-90%')).toEqual({
        'background-image': 'linear-gradient(to right, #625fff 25%, #f6339a 90%)',
      });
    });

    it('supports arbitrary color values', async () => {
      expect(await base('bg-linear-to-r from-[#ff0000] to-[#0000ff]')).toEqual({
        'background-image': 'linear-gradient(to right, #ff0000 0%, #0000ff 100%)',
      });
    });

    it('preserves non-gradient classes on the element', async () => {
      expect(await base('p-4 bg-linear-to-r from-red-500 to-blue-500 rounded')).toEqual({
        'background-image': 'linear-gradient(to right, #fb2c36 0%, #3080ff 100%)',
        padding: '16px',
        'border-radius': '4px',
      });
    });
  });
});

// Not ported from tailwindcss.test.ts, each because it covers something we don't do:
// - css.exclude, scopedSources, rewriteImportsSourceNone, filePath / config.root resolution:
//   Maizzle build configuration and @import/@source plumbing.
// - HTML entity decoding, `<style raw>`, error fallbacks and warnings, short-circuits for empty
//   <style>, multiple <style> tags, preserving HTML around <style>, <style type>: we don't compile
//   <style> tags in the document.
// - calc() via mso-padding-alt-* / mso-margin-alt-*: Maizzle's own Tailwind preset utilities
//   (the calc folding itself is ported above with p-*/m-*).
// - Gradient class naming (generated class, -2/-3 suffixes, alphabetical stop order, bare
//   bg-radial name, one shared rule, source position of the rule): we inline gradients rather
//   than generating a class.
