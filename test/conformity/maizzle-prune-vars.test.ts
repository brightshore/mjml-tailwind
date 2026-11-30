// Ports Maizzle's pruneVars postcss plugin tests. Upstream removes custom properties nothing
// references and keeps the ones that are referenced (resolveProps resolves those separately). We
// never output custom properties at all: referenced ones are resolved into the values that use
// them. So "removed" cases assert the property is absent, and "kept" cases assert the value it
// carries arrived resolved, with the property itself still absent.

import { describe, expect, it } from 'vitest';
import type { LoweredClasses } from '../../src/index.js';
import { lowered, styleObject } from './helpers.js';

const css = `
:root { --unused: #123456; --a: 1px; --b: 2px; --c: 3px }
:root { --brand: #123456; --base: #654321; --alias: var(--base); --mid: 2px; --top: var(--mid) }
:root { --d1: 1px; --d2: var(--d1); --d3: var(--d2); --used: #123456; --unused2: #654321 }
:root { --gap: 10px; --s: 5px; --cyc-a: var(--cyc-b); --cyc-b: var(--cyc-a) }
@layer theme { :root { --layer-unused: #123456; --layer-used: #654321 } }
@media (max-width: 600px) { :root { --media-unused: #123456 } }
@media (max-width: 600px) { :root { --media-dark: #111111 } .pv-media-used { color: var(--media-dark) } }

.pv-foo { color: #0000ff }
.pv-local-unused { --unused-local: #123456; color: #0000ff }
.pv-root-used { color: var(--brand) }
.pv-local-used { --x: 10px; margin: var(--x) }
.pv-shared-def { --shared: #123456 }
.pv-shared-use { color: var(--shared) }
.pv-chain { color: var(--alias) }
.pv-deep { margin: var(--d3) }
.pv-used-only { color: var(--used) }
.pv-x-a { --x: #123456 }
.pv-x-b { --x: #654321 }
.pv-x-use { color: var(--x) }
.pv-regular { color: #123456; font-size: 16px; margin: 10px }
.pv-layer { color: var(--layer-used) }
.pv-fallback { color: var(--used, #0000ff) }
.pv-circular { color: #123456; background-color: var(--cyc-a) }
.pv-shorthand { margin: var(--gap) 0 var(--gap) 0 }
.pv-repeat { padding: var(--s) var(--s) }
`;

const options = { css };

async function base(classes: string): Promise<Record<string, string>> {
  return styleObject((await lowered(classes, options)).base);
}

const text = (out: LoweredClasses) => JSON.stringify(out);

// Upstream: src/tests/plugins/pruneVars.test.ts
describe('maizzle pruneVars', () => {
  describe('unused variables', () => {
    it('removes a single unused custom property', async () => {
      const out = await lowered('pv-foo', options);
      expect(text(out)).not.toContain('--unused');
      expect(styleObject(out.base)).toEqual({ color: '#0000ff' });
    });

    it('removes multiple unused custom properties', async () => {
      const out = text(await lowered('pv-foo', options));
      for (const name of ['--a', '--b', '--c']) expect(out).not.toContain(name);
    });

    it('removes unused local custom property', async () => {
      const out = await lowered('pv-local-unused', options);
      expect(text(out)).not.toContain('--unused-local');
      expect(styleObject(out.base)).toEqual({ color: '#0000ff' });
    });
  });

  describe('used variables', () => {
    // Upstream keeps these properties; we resolve them and output none.
    it('resolves a custom property referenced by var()', async () => {
      const out = await lowered('pv-root-used', options);
      expect(styleObject(out.base)).toEqual({ color: '#123456' });
      expect(text(out)).not.toContain('--brand');
      expect(text(out)).not.toContain('var(');
    });

    it('resolves a local custom property referenced in the same rule', async () => {
      expect(await base('pv-local-used')).toEqual({ margin: '10px' });
    });

    it('resolves a custom property set by another class on the same element', async () => {
      // Upstream's `.a { --shared } .b { color: var(--shared) }` works in a browser when the
      // element (or an ancestor) has both. We resolve per element, from that element's classes.
      expect(await base('pv-shared-def pv-shared-use')).toEqual({ color: '#123456' });
    });
  });

  describe('dependency chains', () => {
    it('resolves vars in a chain that is ultimately consumed', async () => {
      expect(await base('pv-chain')).toEqual({ color: '#654321' });
    });

    it('removes a chain of vars where the top is never consumed', async () => {
      const out = text(await lowered('pv-regular', options));
      expect(out).not.toContain('--mid');
      expect(out).not.toContain('--top');
    });

    it('resolves a deep chain when the leaf is consumed', async () => {
      const out = await lowered('pv-deep', options);
      expect(styleObject(out.base)).toEqual({ margin: '1px' });
      expect(text(out)).not.toMatch(/--d\d/);
    });
  });

  describe('mixed used and unused', () => {
    it('removes only the unused vars', async () => {
      const out = await lowered('pv-used-only', options);
      expect(styleObject(out.base)).toEqual({ color: '#123456' });
      expect(text(out)).not.toContain('--unused2');
    });

    it('handles multiple declarations of the same var', async () => {
      expect(await base('pv-x-a pv-x-use')).toEqual({ color: '#123456' });
      expect(await base('pv-x-b pv-x-use')).toEqual({ color: '#654321' });
    });
  });

  describe('regular properties', () => {
    it('does not touch non-custom properties', async () => {
      expect(await base('pv-regular')).toEqual({ color: '#123456', 'font-size': '16px', margin: '10px' });
    });
  });

  describe('at-rules', () => {
    it('removes unused vars inside @media', async () => {
      expect(text(await lowered('pv-foo', options))).not.toContain('--media-unused');
    });

    it('does not output a var from a :root inside @media', async () => {
      // Upstream keeps `--dark: black` and the var() using it, for the browser to resolve. We take
      // only unconditional :root variables as globals and never output var(), so this rule's
      // color has nothing to resolve to and is dropped.
      const out = await lowered('pv-media-used', options);
      expect(text(out)).not.toContain('--media-dark');
      expect(text(out)).not.toContain('var(');
      expect(out.head.flatMap((h) => h.declarations)).toEqual([]);
    });

    it('handles vars inside @layer', async () => {
      const out = await lowered('pv-layer', options);
      expect(styleObject(out.base)).toEqual({ color: '#654321' });
      expect(text(out)).not.toContain('--layer-unused');
      expect(text(out)).not.toContain('--layer-used');
    });
  });

  describe('edge cases', () => {
    it('handles empty input', async () => {
      expect(text(await lowered('', options))).not.toContain('--');
    });

    it('handles CSS with no custom properties', async () => {
      expect(await base('pv-foo')).toEqual({ color: '#0000ff' });
    });

    it('handles var() with fallback, the variable winning', async () => {
      expect(await base('pv-fallback')).toEqual({ color: '#123456' });
    });

    it('handles circular dependency without hanging', async () => {
      const out = await lowered('pv-circular', options);
      expect(styleObject(out.base)).toEqual({ color: '#123456' });
      expect(text(out)).not.toContain('--cyc');
    });

    it('handles var() in shorthand values', async () => {
      expect(await base('pv-shorthand')).toEqual({ margin: '10px 0' });
    });

    it('handles multiple var() refs to the same property', async () => {
      expect(await base('pv-repeat')).toEqual({ padding: '5px' });
    });
  });
});
