// Conformity with React Email's Tailwind specs (resend/react-email, MIT): email-safe declaration
// values and media queries. Each upstream stylesheet is fed through our own lowering in place of
// the Tailwind build (react-email-helpers.ts).
//
// Colour convention: upstream writes `rgb(r,g,b)` / `rgb(r,g,b,a)`; ours writes opaque colours as
// lowercase 6-digit hex and translucent ones as `rgba(r, g, b, a)`.

import { describe, expect, it } from 'vitest';
import { renderRules } from '../../src/core/fallback.js';
import { styleObject } from './helpers.js';
import { lowerCss } from './react-email-helpers.js';

/** The inline style one rule of declarations lowers to. */
const lower = (declarations: string) => styleObject(lowerCss(`.x { ${declarations} }`, 'x').base);
const colour = (value: string) => lower(`color: ${value};`).color;

/** Head CSS for an element's non-inlinable rules, as the transform renders it (selectors kept). */
const headCss = (css: string, classes: string) =>
  renderRules(
    lowerCss(css, classes).head.map((h) => ({
      selector: h.rule.selector,
      media: h.rule.media,
      decls: h.decls,
    })),
    true,
  );

// Ports packages/react-email/src/components/tailwind/utils/css/sanitize-declarations.spec.ts
describe('sanitize-declarations', () => {
  it('converts border-radius:calc(Infinity * 1px) to border-radius:9999px', () => {
    for (const value of [
      'calc(Infinity * 1px)',
      'calc(infinity * 1px)',
      'calc(infinity*1px)',
      'calc(Infinity*1px)',
    ])
      expect(lower(`border-radius: ${value};`)).toEqual({ 'border-radius': '9999px' });
  });

  it('converts calc(infinity * 1px) for corner border-radius longhands', () => {
    expect(lower('border-top-left-radius: calc(infinity * 1px);')).toEqual({
      'border-top-left-radius': '9999px',
    });
  });

  it('converts calc(infinity * 1px) for logical border-radius longhands', () => {
    const el = lowerCss(
      '.rounded-e-full { border-start-end-radius: calc(infinity * 1px); border-end-end-radius: calc(infinity * 1px); }',
      'rounded-e-full',
    );
    expect(styleObject(el.base)).toEqual({
      'border-top-right-radius': '9999px',
      'border-bottom-right-radius': '9999px',
    });
    expect(el.head).toEqual([]);
  });

  it('separates padding-block and single-value padding-inline', () => {
    // Upstream lists right before left and bottom before top; the declarations are the same.
    expect(lower('padding-block: 10px 20%;')).toEqual({ 'padding-top': '10px', 'padding-bottom': '20%' });
    expect(lower('padding-inline: 99rem;')).toEqual({ 'padding-left': '1584px', 'padding-right': '1584px' });
    expect(lower('padding-block: 8px;')).toEqual({ 'padding-top': '8px', 'padding-bottom': '8px' });
  });

  it('separates margin-block and single-value margin-inline', () => {
    expect(lower('margin-block: 10px 20%;')).toEqual({ 'margin-top': '10px', 'margin-bottom': '20%' });
    expect(lower('margin-inline: 99rem;')).toEqual({ 'margin-left': '1584px', 'margin-right': '1584px' });
    expect(lower('margin-block: 8px;')).toEqual({ 'margin-top': '8px', 'margin-bottom': '8px' });
  });

  it('separates two-value padding-inline and margin-inline', () => {
    expect(lower('padding-inline: 4px 14px;')).toEqual({ 'padding-left': '4px', 'padding-right': '14px' });
    expect(lower('margin-inline: 4px 14px;')).toEqual({ 'margin-left': '4px', 'margin-right': '14px' });
  });

  it('separates two-value logical shorthands with auto, var, or calc', () => {
    expect(lower('margin-inline: 1rem auto;')).toEqual({ 'margin-left': '16px', 'margin-right': 'auto' });
    expect(lower('margin-inline: 0 auto;')).toEqual({ 'margin-left': '0', 'margin-right': 'auto' });
    expect(lower('padding-inline: 10px calc(1rem + 2px);')).toEqual({
      'padding-left': '10px',
      // Upstream keeps calc(1rem + 2px); with physical properties lightningcss folds it.
      'padding-right': '18px',
    });
  });

  it('oklch to rgb conversion', () => {
    // lightningcss maps out-of-sRGB colours into gamut by reducing chroma (CSS Color 4) where
    // upstream clips each channel, and rounds channels slightly differently:
    // upstream rgb(0,255,229) for oklch(90.5% 0.2 180), out of gamut; rgb(255,251,126,0.8).
    expect(colour('oklch(90.5% 0.2 180)')).toBe('#46ffe3');
    expect(colour('oklch(96.6% 0.147 107 / 80%)')).toBe('rgba(255, 251, 127, 0.8)');
    expect(colour('oklch(96.6% 0.147 107deg / 80%)')).toBe('rgba(255, 251, 127, 0.8)');
    expect(colour('oklch(92.6% 0.0546 218 / 50%)')).toBe('rgba(191, 240, 255, 0.5)');
    expect(colour('oklch(88.3% 0.102 329)')).toBe('#ffc1fa');
    expect(colour('oklch(69.3% 0.206 42.8)')).toBe('#ff6400');
  });

  it('rgba space syntax to comma syntax conversion', () => {
    expect(colour('rgb(255 0 128)')).toBe('#ff0080');
    expect(colour('rgb(255 0 128 / 0.5)')).toBe('rgba(255, 0, 128, 0.5)');
    expect(colour('rgb(100% 0% 50% / 50%)')).toBe('rgba(255, 0, 128, 0.5)');
    expect(colour('rgb(255 0 128 / 50%)')).toBe('rgba(255, 0, 128, 0.5)');
    expect(colour('rgb(255 0 128 / 1)')).toBe('#ff0080');
    expect(lower('background: linear-gradient(rgb(0 0 255), rgb(0 255 0 / 0.8));')).toEqual({
      background: 'linear-gradient(#0000ff, rgba(0, 255, 0, 0.8))',
    });
    expect(colour('rgb(  255   0   128  /  0.7  )')).toBe('rgba(255, 0, 128, 0.7)');
    expect(colour('rgb(0 0 0)')).toBe('#000000');
    expect(colour('rgb(255, 0, 128)')).toBe('#ff0080');
    expect(colour('rgba(255 0 128 / 0.5)')).toBe('rgba(255, 0, 128, 0.5)');
    expect(colour('rgba(100% 0% 50% / 100%)')).toBe('#ff0080');
    expect(colour('rgba(255, 0, 128, 0.5)')).toBe('rgba(255, 0, 128, 0.5)');
  });

  it('hex to rgb conversion', () => {
    expect(colour('#f0a')).toBe('#ff00aa');
    // Upstream keeps the alpha unrounded (0.5333333333333333, 0.5019607843137255).
    expect(colour('#f0a8')).toBe('rgba(255, 0, 170, 0.533)');
    expect(colour('#ff00aa')).toBe('#ff00aa');
    expect(colour('#ff00aa80')).toBe('rgba(255, 0, 170, 0.5)');
    expect(colour('#000')).toBe('#000000');
    expect(colour('#fff')).toBe('#ffffff');
    expect(colour('#00ff00')).toBe('#00ff00');
    expect(colour('#0000ff')).toBe('#0000ff');
    expect(colour('#abcdef')).toBe('#abcdef');
    expect(colour('#ABCDEF')).toBe('#abcdef');
    expect(colour('#AbCdEf')).toBe('#abcdef');
    expect(colour('#ff000000')).toBe('rgba(255, 0, 0, 0)');
    // Upstream's last colour is rgb(0,105,199): oklch(50% 0.2 240) is out of sRGB, and
    // lightningcss maps it into gamut by chroma (see oklch above) rather than clipping.
    expect(lower('background: linear-gradient(#0000ff, rgb(0 255 0), oklch(50% 0.2 240));')).toEqual({
      background: 'linear-gradient(#0000ff, #00ff00, #006aa2)',
    });
    expect(lower('content: "Visit our site at example.com#section";')).toEqual({
      content: '"Visit our site at example.com#section"',
    });
    expect(
      lower('color: #0000ff; background-color: #00ff00; border-color: #abcdef; box-shadow: 0 0 10px #333;'),
    ).toEqual({
      color: '#0000ff',
      'background-color': '#00ff00',
      'border-color': '#abcdef',
      'box-shadow': '0 0 10px #333333',
    });
  });

  it('hex to rgb conversion: colours with a short CSS name stay hex', () => {
    expect(colour('#ff0000')).toBe('#ff0000');
    expect(colour('#ff0000ff')).toBe('#ff0000');
    expect(colour('rgb(255 0 0)')).toBe('#ff0000');
    expect(lower('background: linear-gradient(#ff0000, #00ff00, #0000ff);')).toEqual({
      background: 'linear-gradient(#ff0000, #00ff00, #0000ff)',
    });
    expect(lower('color: #ff0000; box-shadow: 0 0 10px #333;')).toEqual({
      color: '#ff0000',
      'box-shadow': '0 0 10px #333333',
    });
    expect(lower('border-color: rgb(128, 128, 128);')).toEqual({ 'border-color': '#808080' });
  });

  // A variant of upstream's string case: text inside a quoted string is not a colour.
  it('leaves hex-looking text inside strings alone', () => {
    expect(lower('content: "Call #add now";')).toEqual({ content: '"Call #add now"' });
  });

  it('handles transparency generated with color-mix', () => {
    expect(
      lower('background-color: color-mix(in oklab, oklch(54.6% 0.245 262.881) 60%, transparent);'),
    ).toEqual({ 'background-color': 'rgba(21, 93, 252, 0.6)' });
  });

  it('converts the color-mix opacity percentage into a decimal alpha', () => {
    const mix = (p: string) =>
      lower(`background-color: color-mix(in oklab, oklch(54.6% 0.245 262.881) ${p}, transparent);`)[
        'background-color'
      ];
    expect(mix('50%')).toBe('rgba(21, 93, 252, 0.5)');
    expect(mix('12.5%')).toBe('rgba(21, 93, 252, 0.125)');
    expect(mix('100%')).toBe('#155dfc');
  });

  describe('complex scenarios', () => {
    it('handles multiple declarations with different rgb formats', () => {
      // Upstream's border-color is rgb(128, 128, 128); the named-colour case above covers it, and a
      // colour with no short name stands in for it here.
      expect(
        lower(
          'color: rgb(255 0 128 / 0.5); background-color: rgb(0 255 0); border-color: rgb(120, 120, 120);',
        ),
      ).toEqual({
        color: 'rgba(255, 0, 128, 0.5)',
        'background-color': '#00ff00',
        'border-color': '#787878',
      });
    });

    it('handles nested rules', () => {
      // Upstream uses a `div` selector; ours only reads rules for the element's classes.
      const css = '@media (min-width: 768px) { .x { color: rgb(255 0 128 / 0.8); } }';
      expect(headCss(css, 'x')).toBe(
        '@media (min-width: 768px) {\n  .x { color: rgba(255, 0, 128, 0.8) !important; }\n}',
      );
    });
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/downlevel-for-email-clients.spec.ts
describe('downlevel-for-email-clients', () => {
  describe('range syntax', () => {
    it('converts width>= to min-width', () => {
      expect(headCss('@media (width>=40rem){.sm_p-4{padding:1rem}}', 'sm_p-4')).toBe(
        '@media (min-width: 40rem) {\n  .sm_p-4 { padding: 16px !important; }\n}',
      );
    });

    it('converts width<= to max-width', () => {
      expect(headCss('@media (width<=40rem){.max-sm_p-4{padding:1rem}}', 'max-sm_p-4')).toBe(
        '@media (max-width: 40rem) {\n  .max-sm_p-4 { padding: 16px !important; }\n}',
      );
    });

    it('converts width< to max-width', () => {
      const media = lowerCss('@media (width<40rem){.max-sm_text-red{color:red}}', 'max-sm_text-red').head[0]
        ?.rule.media[0];
      expect(media).toMatch(/^\(max-width:/);
    });

    it('converts width> to min-width', () => {
      const media = lowerCss('@media (width>40rem){.sm_p-4{padding:1rem}}', 'sm_p-4').head[0]?.rule.media[0];
      expect(media).toMatch(/^\(min-width:/);
    });

    it('does not affect non-range media queries', () => {
      // A bare class under prefers-color-scheme: dark is the dark context (MJML --dark attributes).
      const el = lowerCss('@media (prefers-color-scheme:dark){.dark{color:white}}', 'dark');
      expect(styleObject(el.dark)).toEqual({ color: '#ffffff' });
      expect(el.head).toEqual([]);
    });
  });

  describe('unnesting', () => {
    it('unnests @media from inside a selector', () => {
      expect(
        headCss('.sm_bg-red{@media (min-width:40rem){background-color:red!important}}', 'sm_bg-red'),
      ).toBe('@media (min-width: 40rem) {\n  .sm_bg-red { background-color: #ff0000 !important; }\n}');
    });

    it('handles combined range syntax + nesting', () => {
      expect(
        headCss(
          '.sm_bg-red{@media (width>=40rem){background-color:rgb(255,162,162)!important}}',
          'sm_bg-red',
        ),
      ).toBe('@media (min-width: 40rem) {\n  .sm_bg-red { background-color: #ffa2a2 !important; }\n}');
    });

    it('handles multiple concatenated rules', () => {
      const css =
        '.sm_bg-red{@media (width>=40rem){background-color:red!important}}' +
        '.md_bg-blue{@media (width>=48rem){background-color:blue!important}}';
      expect(headCss(css, 'sm_bg-red')).toBe(
        '@media (min-width: 40rem) {\n  .sm_bg-red { background-color: #ff0000 !important; }\n}',
      );
      expect(headCss(css, 'md_bg-blue')).toBe(
        '@media (min-width: 48rem) {\n  .md_bg-blue { background-color: #0000ff !important; }\n}',
      );
    });

    it('unnests dark mode media queries', () => {
      const el = lowerCss(
        '.dark_text-white{@media (prefers-color-scheme:dark){color:rgb(255,255,255)!important}}',
        'dark_text-white',
      );
      expect(el.dark).toEqual([{ prop: 'color', value: '#ffffff', important: true }]);
      expect(el.head).toEqual([]);
    });

    it('preserves rules without nested @media', () => {
      const el = lowerCss('.bg-red{background-color:red}', 'bg-red');
      expect(styleObject(el.base)).toEqual({ 'background-color': '#ff0000' });
      expect(el.head).toEqual([]);
    });

    it('preserves already top-level @media rules', () => {
      expect(headCss('@media (min-width:40rem){.sm_p-4{padding:1rem!important}}', 'sm_p-4')).toBe(
        '@media (min-width: 40rem) {\n  .sm_p-4 { padding: 16px !important; }\n}',
      );
    });

    it('handles multiple @media nested in one selector', () => {
      expect(
        headCss(
          '.multi{@media (width>=40rem){color:red!important}@media (width>=48rem){color:blue!important}}',
          'multi',
        ),
      ).toBe(
        '@media (min-width: 40rem) {\n  .multi { color: #ff0000 !important; }\n}\n' +
          '@media (min-width: 48rem) {\n  .multi { color: #0000ff !important; }\n}',
      );
    });

    it('handles empty stylesheet', () => {
      expect(lowerCss('', 'x')).toEqual({ base: [], dark: [], autoDark: [], mobile: [], head: [] });
    });
  });
});
