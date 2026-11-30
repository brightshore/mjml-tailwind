// Ports Maizzle's resolveProps postcss plugin tests: var() resolution from :root, local custom
// properties, Tailwind's composable empty-fallback pattern and fallbacks. Upstream runs the plugin
// on raw CSS; here the same CSS goes in through the `css` option and comes out of our lowering as
// one element's declarations (`lowered()`), or straight through `resolveVars` where the case is
// about the function itself.
//
// Color values are swapped for ones with no CSS keyword (upstream uses red/blue), so these cases
// test var resolution rather than keyword handling; keyword handling has its own cases in
// maizzle-tailwindcss.test.ts.

import { describe, expect, it } from 'vitest';
import { resolveVars } from '../../src/core/lower.js';
import { lowered, styleObject } from './helpers.js';

const css = `
:root {
  --brand: #123456;
  --base: #654321;
  --alias: var(--base);
  --x: 10px;
  --y: 20px;
  --global: #2468ac;
  --backup: #00aa55;
  --light: #fafafa;
  --alias-unknown: var(--unknown);
}
@media (prefers-color-scheme: dark) { :root { --dark: #111111 } }
@layer theme { :root { --fw-custom: 700; --color-custom: #abcdef } }
@layer utilities { .rp-layer { font-weight: var(--fw-custom); color: var(--color-custom) } }
@property foo { syntax: "*"; inherits: false }

.rp-root { color: var(--brand) }
.rp-chain { color: var(--alias) }
.rp-multi { margin: var(--x) var(--y) }
.rp-light { color: var(--light) }
.rp-dark { color: var(--dark, #123456) }
.rp-local { --my-color: #123456; color: var(--my-color) }
.rp-locals { --a: 10px; --b: 20px; margin: var(--a) var(--b) }
.rp-local-chain { --base-local: #123456; --alias-local: var(--base-local); color: var(--alias-local) }
.rp-local-root { --local: var(--global); color: var(--local) }
.rp-local-two { --a: #123456; --b: #654321; color: var(--a); background: var(--b) }
.rp-composable-two {
  --tw-ordinal: ordinal;
  --tw-numeric-spacing: tabular-nums;
  font-variant-numeric: var(--tw-ordinal,) var(--tw-slashed-zero,) var(--tw-numeric-figure,) var(--tw-numeric-spacing,) var(--tw-numeric-fraction,);
}
.rp-composable-empty { font-variant-numeric: var(--tw-ordinal,) var(--tw-slashed-zero,) }
.rp-shadow {
  --tw-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1);
  box-shadow: var(--tw-ring-offset-shadow,) var(--tw-ring-shadow,) var(--tw-shadow);
}
.rp-missing { color: var(--missing, #123456) }
.rp-empty-fallback { --a: tabular-nums; font-variant-numeric: var(--a,) var(--missing,) }
.rp-nested-fallback { color: var(--missing, var(--backup)) }
.rp-inner-fallback { color: var(--a, var(--b, #123456)) }
.rp-unknown { color: var(--unknown) }
.rp-unknown-then-known { background: var(--unknown) var(--brand) }
.rp-malformed { content: "var(--x" }
.rp-keep { color: #123456 }
.rp-alias-unknown { color: var(--alias-unknown) }
.rp-comment { /* note */ color: var(--brand) }
.card { --card-bg: #fff; --card-radius: 8px; background: var(--card-bg); border-radius: var(--card-radius) }
.btn { --btn-padding: 12px 24px; color: var(--brand); padding: var(--btn-padding) }
.rp-plain { color: #123456; margin: 10px }
.rp-only-vars { --unused: #123456 }
.rp-mixed { --x: #123456; color: var(--x); font-size: 16px }
.rp-a { --q: #123456; color: var(--q) }
.rp-b { --q: #654321; color: var(--q) }
.rp-space { --x: #123456; color: var( --x ) }
@media (max-width: 600px) { .rp-media { color: var(--brand) } }
`;

const options = { css };

async function base(classes: string): Promise<Record<string, string>> {
  return styleObject((await lowered(classes, options)).base);
}

async function everything(classes: string): Promise<string> {
  return JSON.stringify(await lowered(classes, options));
}

// Upstream: src/tests/plugins/resolveProps.test.ts
describe('maizzle resolveProps', () => {
  describe(':root vars', () => {
    it('resolves var() referencing :root', async () => {
      expect(await base('rp-root')).toEqual({ color: '#123456' });
      expect(await everything('rp-root')).not.toContain('var(');
    });

    it('never outputs :root custom property declarations', async () => {
      // Upstream removes them from the stylesheet; we only ever output an element's own
      // declarations, so neither the property nor :root can appear.
      const out = await everything('rp-root');
      expect(out).not.toContain('--brand');
      expect(out).not.toContain(':root');
    });

    it('resolves chained :root vars', async () => {
      expect(await base('rp-chain')).toEqual({ color: '#654321' });
    });

    it('resolves multiple :root vars in one value', async () => {
      expect(await base('rp-multi')).toEqual({ margin: '10px 20px' });
    });

    it('resolves :root vars inside @layer', async () => {
      expect(await base('rp-layer')).toEqual({ 'font-weight': '700', color: '#abcdef' });
      const out = await everything('rp-layer');
      expect(out).not.toContain('var(');
      expect(out).not.toContain('--fw-custom');
      expect(out).not.toContain('--color-custom');
    });

    it("resolves Tailwind's own theme variables from its @layer theme", async () => {
      expect(await base('font-bold text-red-500')).toEqual({ color: '#fb2c36', 'font-weight': '700' });
    });

    it('skips :root inside @media', async () => {
      expect(await base('rp-light')).toEqual({ color: '#fafafa' });
      // Upstream keeps the @media :root block in the stylesheet. We never output :root, so the
      // equivalent is that its variable is not taken as a global: the fallback applies.
      expect(await base('rp-dark')).toEqual({ color: '#123456' });
    });
  });

  describe('local vars', () => {
    it('resolves var() referencing local declaration in same rule', async () => {
      expect(await base('rp-local')).toEqual({ color: '#123456' });
      const out = await everything('rp-local');
      expect(out).not.toContain('--my-color');
      expect(out).not.toContain('var(');
    });

    it('resolves multiple local vars', async () => {
      expect(await base('rp-locals')).toEqual({ margin: '10px 20px' });
    });

    it('resolves local var referencing another local var', async () => {
      expect(await base('rp-local-chain')).toEqual({ color: '#123456' });
    });

    it('resolves local var referencing a :root var', async () => {
      expect(await base('rp-local-root')).toEqual({ color: '#2468ac' });
    });

    it('removes all local --* declarations after resolution', async () => {
      expect(await base('rp-local-two')).toEqual({ color: '#123456', background: '#654321' });
      expect(await everything('rp-local-two')).not.toMatch(/"--/);
    });
  });

  describe('Tailwind composable pattern', () => {
    it('resolves tabular-nums correctly', async () => {
      // The real Tailwind utility rather than upstream's hand-written copy of it.
      expect(await base('tabular-nums')).toEqual({ 'font-variant-numeric': 'tabular-nums' });
      const out = await everything('tabular-nums');
      expect(out).not.toContain('var(');
      expect(out).not.toContain('--tw-');
    });

    it('resolves multiple active composable vars', async () => {
      expect(await base('rp-composable-two')).toEqual({ 'font-variant-numeric': 'ordinal tabular-nums' });
      expect(await base('ordinal tabular-nums')).toEqual({ 'font-variant-numeric': 'ordinal tabular-nums' });
    });

    it('removes declaration when all composable vars are empty', async () => {
      expect(await base('rp-composable-empty')).toEqual({});
    });

    it('resolves shadow composable pattern', async () => {
      // rgb(0 0 0 / 0.1) is written in our rgba(r, g, b, a) form.
      expect(await base('rp-shadow')).toEqual({ 'box-shadow': '0 10px 15px -3px rgba(0, 0, 0, 0.1)' });
    });
  });

  describe('fallbacks', () => {
    it('uses fallback when var is not defined', async () => {
      expect(await base('rp-missing')).toEqual({ color: '#123456' });
    });

    it('uses empty fallback', async () => {
      // Upstream uses a made-up `custom` property; a real one keeps lightningcss in the loop.
      expect(await base('rp-empty-fallback')).toEqual({ 'font-variant-numeric': 'tabular-nums' });
    });

    it('resolves nested var() in fallback', async () => {
      expect(await base('rp-nested-fallback')).toEqual({ color: '#00aa55' });
    });

    it('uses inner fallback when both vars missing', async () => {
      expect(await base('rp-inner-fallback')).toEqual({ color: '#123456' });
    });

    it('drops a var() that is unresolvable with no fallback', async () => {
      // Upstream leaves `var(--unknown)` in place. We never output var() (no email client can
      // resolve it), so an unresolvable reference with no fallback resolves to nothing and the
      // declaration goes.
      expect(await base('rp-unknown')).toEqual({});
    });

    it('resolves a later var() after an unresolvable one with no fallback', async () => {
      // Upstream: `var(--unknown) red`. Ours drops the unresolvable part (see above).
      expect(await base('rp-unknown-then-known')).toEqual({ background: '#123456' });
    });

    it('leaves a malformed var( with unbalanced parens untouched', async () => {
      expect(await base('rp-malformed')).toEqual({ content: '"var(--x"' });
    });

    it('resolveVars leaves var( inside a string alone', () => {
      expect(resolveVars('"var(--x"', () => undefined)).toBe('"var(--x"');
    });
  });

  describe('edge cases', () => {
    it('ignores @property whose name is not a custom property', async () => {
      expect(await base('rp-keep')).toEqual({ color: '#123456' });
    });

    it('drops a :root var that references an unresolvable var', async () => {
      // Upstream leaves `var(--unknown)` in the output; we never output var() (see above).
      expect(await base('rp-alias-unknown')).toEqual({});
    });

    it('skips non-declaration nodes when resolving a rule with var refs', async () => {
      expect(await base('rp-comment')).toEqual({ color: '#123456' });
    });
  });

  describe('user custom properties', () => {
    it('resolves user-defined local vars', async () => {
      // #fff is written as six-digit hex.
      expect(await base('card')).toEqual({ background: '#ffffff', 'border-radius': '8px' });
      expect(await everything('card')).not.toContain('--card-');
    });

    it('resolves mixed :root and local vars', async () => {
      expect(await base('btn')).toEqual({ color: '#123456', padding: '12px 24px' });
    });
  });

  describe('edge cases (input shapes)', () => {
    it('handles empty input', async () => {
      expect(await lowered('', options)).toEqual({
        base: [],
        dark: [],
        autoDark: [],
        mobile: [],
        head: [],
        unknown: [],
      });
    });

    it('handles CSS with no vars', async () => {
      expect(await base('rp-plain')).toEqual({ color: '#123456', margin: '10px' });
    });

    it('handles rules with only --* declarations', async () => {
      expect(await base('rp-only-vars')).toEqual({});
    });

    it('preserves non-var declarations in the same rule', async () => {
      expect(await base('rp-mixed')).toEqual({ color: '#123456', 'font-size': '16px' });
    });

    it('handles multiple rules independently', async () => {
      expect(await base('rp-a')).toEqual({ color: '#123456' });
      expect(await base('rp-b')).toEqual({ color: '#654321' });
    });

    it('handles var() with whitespace in name', async () => {
      expect(await base('rp-space')).toEqual({ color: '#123456' });
    });

    it('handles var() inside media queries', async () => {
      const out = await lowered('rp-media', options);
      expect(out.head).toEqual([
        {
          selector: '.rp-media',
          media: ['(max-width: 600px)'],
          supports: [],
          declarations: [{ prop: 'color', value: '#123456', important: false }],
        },
      ]);
    });
  });

  describe('performance', () => {
    it('handles many vars without hanging', () => {
      const vars = new Map<string, string>(
        Array.from({ length: 100 }, (_, i) => [`--v${i}`, `${i}px`] as const),
      );
      const lookup = (name: string) => vars.get(name);
      expect(resolveVars('var(--v0)', lookup)).toBe('0px');
      expect(resolveVars('var(--v99)', lookup)).toBe('99px');
      const all = Array.from({ length: 100 }, (_, i) => `var(--v${i})`).join(' ');
      const resolved = resolveVars(all, lookup);
      expect(resolved).not.toContain('var(');
      expect(resolved.split(' ')).toHaveLength(100);
    });

    it('stops on a circular reference', () => {
      const vars = new Map([
        ['--a', 'var(--b)'],
        ['--b', 'var(--a)'],
      ]);
      expect(resolveVars('var(--a)', (n) => vars.get(n))).toBe('');
    });
  });
});
