import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { attrsOf, doc, render } from './helpers.js';

const base = fileURLToPath(new URL('./fixtures/packages/', import.meta.url));

describe('resolving @import and @plugin from packages', () => {
  it('prefers the style field over main for a stylesheet import', async () => {
    const { mjml } = await render(doc('<mj-text class="bg-pkg">x</mj-text>'), {
      css: '@import "style-pkg";',
      base,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'container-background-color': '#0b6e99' });
  });

  it('prefers the style export condition over default', async () => {
    const { mjml } = await render(doc('<mj-text class="bg-pkg2">x</mj-text>'), {
      css: '@import "style-exports-pkg";',
      base,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'container-background-color': '#7a1fa2' });
  });

  it('prefers the style field over a JavaScript default export', async () => {
    const { mjml } = await render(doc('<mj-text class="bg-pkg3">x</mj-text>'), {
      css: '@import "style-field-exports-pkg";',
      base,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'container-background-color': '#2e7d32' });
  });

  it('resolves an ESM-only plugin package through its import condition', async () => {
    const { mjml } = await render(doc('<mj-text class="tracking-esm">x</mj-text>'), {
      css: '@plugin "esm-plugin";',
      base,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'letter-spacing': '0.12em' });
  });
});
