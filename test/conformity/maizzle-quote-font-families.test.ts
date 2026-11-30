// Ports Maizzle's quoteFontFamilies postcss plugin tests: lightningcss drops the quotes around
// multi-word family names, and they are put back. Upstream re-quotes with double quotes; we use
// single quotes, because our values go inside double-quoted attributes (MJML's font-family and
// inline style). The cases run through `normalizeValue` (the step that re-quotes) and, for the
// first ones, the whole pipeline from a theme font.

import { describe, expect, it } from 'vitest';
import { normalizeValue } from '../../src/core/lower.js';
import { attrsOf, doc, rewrite } from '../helpers.js';
import { inlineStyle } from './helpers.js';

const family = (value: string) => normalizeValue('font-family', value);

const options = {
  theme: {
    fonts: {
      brand: 'Open Sans, Arial, sans-serif',
      plain: 'Roboto, Arial, sans-serif',
      quoted: '"Open Sans", "Helvetica Neue", sans-serif',
      generic: 'ui-sans-serif, system-ui, sans-serif',
    },
  },
};

// Upstream: src/tests/plugins/quoteFontFamilies.test.ts
describe('maizzle quoteFontFamilies', () => {
  it('quotes a multi-word family that lightningcss unquoted', async () => {
    // Upstream: `"Open Sans", Arial, sans-serif`; we single-quote.
    expect(family('Open Sans, Arial, sans-serif')).toBe("'Open Sans', Arial, sans-serif");
    expect(await inlineStyle('font-brand', options)).toEqual({
      'font-family': "'Open Sans', Arial, sans-serif",
    });
    const { mjml } = await rewrite(doc('<mj-text class="font-brand">x</mj-text>'), options);
    expect(attrsOf(mjml, 'mj-text')['font-family']).toBe("'Open Sans', Arial, sans-serif");
  });

  it('leaves single-word families alone', async () => {
    expect(family('Roboto, Arial, sans-serif')).toBe('Roboto, Arial, sans-serif');
    expect(await inlineStyle('font-plain', options)).toEqual({ 'font-family': 'Roboto, Arial, sans-serif' });
  });

  it('preserves already-quoted families', async () => {
    expect(family('"Open Sans", "Helvetica Neue", sans-serif')).toBe(
      '"Open Sans", "Helvetica Neue", sans-serif',
    );
    // Through the pipeline lightningcss unquotes them first, so they come out single-quoted.
    expect(await inlineStyle('font-quoted', options)).toEqual({
      'font-family': "'Open Sans', 'Helvetica Neue', sans-serif",
    });
  });

  it('preserves single-quoted families', () => {
    expect(family("'Open Sans', sans-serif")).toBe("'Open Sans', sans-serif");
  });

  it('does not touch generic keywords with spaces', async () => {
    expect(family('ui-sans-serif, system-ui, sans-serif')).toBe('ui-sans-serif, system-ui, sans-serif');
    // Through the pipeline lightningcss (IE 11 target) also expands system-ui into a fallback
    // stack; the generic keywords themselves stay unquoted.
    const value = (await inlineStyle('font-generic', options))['font-family'] ?? '';
    expect(value.startsWith('ui-sans-serif, system-ui, ')).toBe(true);
    expect(value.endsWith(', sans-serif')).toBe(true);
    expect(value).not.toMatch(/['"](ui-sans-serif|system-ui|sans-serif)['"]/);
  });

  it('quotes multiple multi-word names in one declaration', () => {
    // Upstream: `"Open Sans", "Helvetica Neue", sans-serif`; we single-quote.
    expect(family('Open Sans, Helvetica Neue, sans-serif')).toBe("'Open Sans', 'Helvetica Neue', sans-serif");
  });

  it('handles var() references without quoting', () => {
    // Our pipeline resolves var() before this step; the function still leaves it alone.
    expect(family('var(--font-open-sans), Arial')).toBe('var(--font-open-sans), Arial');
  });

  it('only touches font-family declarations', () => {
    expect(normalizeValue('content', '"hello world"')).toBe('"hello world"');
  });

  it('is a no-op when value has no spaces', () => {
    expect(family('serif')).toBe('serif');
  });
});
