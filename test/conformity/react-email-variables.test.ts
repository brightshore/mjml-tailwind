// Conformity with React Email's Tailwind specs (resend/react-email, MIT): custom property
// resolution, calc folding and Tailwind's empty-fallback var() idiom. Each upstream stylesheet is
// fed through our own lowering in place of the Tailwind build (react-email-helpers.ts).

import { describe, expect, it } from 'vitest';
import { lowered, styleObject } from './helpers.js';
import { lowerCss, lowerCssFor } from './react-email-helpers.js';

const base = (css: string, classes: string) => styleObject(lowerCss(css, classes).base);

// Ports packages/react-email/src/components/tailwind/utils/css/resolve-all-css-variables.spec.ts
describe('resolve-all-css-variables', () => {
  it.each([':root', '*'])('prefers a local definition over an earlier %s default', (selector) => {
    const css = `${selector} { --brand: red; }
      .card { --brand: blue; color: var(--brand); }
      .default { color: var(--brand); }`;
    expect(base(css, 'card')).toEqual({ color: '#0000ff' });
    // Color keywords come out as six-digit hex.
    expect(base(css, 'default')).toEqual({ color: '#ff0000' });
  });

  it.each([
    ['--brand: red; --brand: blue;', 'blue'],
    ['--brand: red !important; --brand: blue;', 'red'],
    ['--brand: red; --brand: blue !important;', 'blue'],
    ['--brand: red !important; --brand: blue !important;', 'blue'],
  ])('uses the winning local declaration in %s', (declarations, expected) => {
    const color = base(
      `:root { --brand: green; } .card { ${declarations} color: var(--brand); }`,
      'card',
    ).color;
    expect(color).toBe(expected === 'blue' ? '#0000ff' : '#ff0000');
  });

  it('preserves an earlier important definition on .card', () => {
    const css = '.card { --brand: red !important; } .card { --brand: blue; color: var(--brand); }';
    expect(base(css, 'card')).toEqual({ color: '#ff0000' });
  });

  it.each(['*', '*, .other', ':where(*)', ':is(*)'])(
    'preserves an earlier important definition on %s',
    (selector) => {
      const css = `${selector} { --brand: red !important; } .card { --brand: blue; color: var(--brand); }`;
      expect(base(css, 'card')).toEqual({ color: '#ff0000' });
    },
  );

  it('prefers a local declaration over an inherited important root default', () => {
    const css = ':root { --brand: red !important; } .card { --brand: blue; color: var(--brand); }';
    expect(base(css, 'card')).toEqual({ color: '#0000ff' });
  });

  it('prefers a local important declaration over a universal important default', () => {
    const css = '* { --brand: red !important; } .card { --brand: blue !important; color: var(--brand); }';
    expect(base(css, 'card')).toEqual({ color: '#0000ff' });
  });

  it('ignores @layer (properties) defined for browser compatibility', () => {
    const css = `/*! tailwindcss v4.1.12 | MIT License | https://tailwindcss.com */
@layer properties;
@layer theme, base, components, utilities;
@layer theme {
  :root, :host {
    --color-red-500: oklch(63.7% 0.237 25.331);
    --color-blue-400: oklch(70.7% 0.165 254.624);
    --color-blue-600: oklch(54.6% 0.245 262.881);
    --color-gray-200: oklch(92.8% 0.006 264.531);
    --color-black: #000;
    --color-white: #fff;
    --spacing: 0.25rem;
    --text-sm: 0.875rem;
    --text-sm--line-height: calc(1.25 / 0.875);
    --radius-md: 0.375rem;
  }
}
@layer utilities {
  .mt-8 { margin-top: calc(var(--spacing) * 8); }
  .rounded-md { border-radius: var(--radius-md); }
  .bg-blue-600 { background-color: var(--color-blue-600); }
  .bg-red-500 { background-color: var(--color-red-500); }
  .bg-white { background-color: var(--color-white); }
  .p-4 { padding: calc(var(--spacing) * 4); }
  .px-3 { padding-inline: calc(var(--spacing) * 3); }
  .py-2 { padding-block: calc(var(--spacing) * 2); }
  .text-sm { font-size: var(--text-sm); line-height: var(--tw-leading, var(--text-sm--line-height)); }
  .text-\\[14px\\] { font-size: 14px; }
  .leading-\\[24px\\] { --tw-leading: 24px; line-height: 24px; }
  .text-black { color: var(--color-black); }
  .text-blue-400 { color: var(--color-blue-400); }
  .text-blue-600 { color: var(--color-blue-600); }
  .text-gray-200 { color: var(--color-gray-200); }
  .no-underline { text-decoration-line: none; }
}
@property --tw-leading { syntax: "*"; inherits: false; }
@layer properties {
  @supports ((-webkit-hyphens: none) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color:rgb(from red r g b)))) {
    *, ::before, ::after, ::backdrop { --tw-leading: initial; }
  }
}`;
    // Upstream leaves calc() and oklch() for later passes; ours folds them (rem → px, hex colors,
    // padding-inline/-block → longhands, unitless line-height, text-decoration-line →
    // text-decoration). The point carried over: `--tw-leading: initial` from the properties layer
    // does not shadow the theme's line-height.
    const expected: Record<string, Record<string, string>> = {
      'mt-8': { 'margin-top': '32px' },
      'rounded-md': { 'border-radius': '6px' },
      'bg-blue-600': { 'background-color': '#155dfc' },
      'bg-red-500': { 'background-color': '#fb2c36' },
      'bg-white': { 'background-color': '#ffffff' },
      'p-4': { padding: '16px' },
      'px-3': { 'padding-left': '12px', 'padding-right': '12px' },
      'py-2': { 'padding-top': '8px', 'padding-bottom': '8px' },
      'text-sm': { 'font-size': '14px', 'line-height': '1.42857' },
      'text-[14px]': { 'font-size': '14px' },
      'leading-[24px]': { 'line-height': '24px' },
      'text-black': { color: '#000000' },
      // Tailwind's docs list #51a2ff: blue-400 is just outside sRGB, and lightningcss maps it in by
      // chroma rather than clipping (see the oklch case in react-email-declarations.test.ts).
      'text-blue-400': { color: '#54a2ff' },
      'text-blue-600': { color: '#155dfc' },
      'text-gray-200': { color: '#e5e7eb' },
      'no-underline': { 'text-decoration': 'none' },
    };
    const names = Object.keys(expected);
    const results = lowerCssFor(
      css,
      names.map((n) => [n]),
    );
    const actual = Object.fromEntries(names.map((n, i) => [n, styleObject(results[i]?.base ?? [])]));
    expect(actual).toEqual(expected);
  });

  it('works with simple css variables on a :root', () => {
    expect(base(':root { --width: 100px; } .box { width: var(--width); }', 'box')).toEqual({
      width: '100px',
    });
  });

  it('works for variables across different CSS layers', () => {
    const css = `@layer base { :root { --width: 100px; } }
      @layer utilities { .box { width: var(--width); } }`;
    expect(base(css, 'box')).toEqual({ width: '100px' });
  });

  it('works with multiple variables in the same declaration', () => {
    const css = `:root { --top: 101px; --bottom: 102px; --right: 103px; --left: 104px; }
      .box { margin: var(--top) var(--right) var(--bottom) var(--left); }`;
    expect(base(css, 'box')).toEqual({ margin: '101px 103px 102px 104px' });
  });

  it('drops a declaration whose variable has no definition', () => {
    // Upstream keeps `width: var(--width)`; custom properties never reach our output, so the
    // unresolvable declaration is dropped instead.
    expect(lowerCss('.box { width: var(--width); }', 'box').base).toEqual([]);
  });

  it('works with variables set in the same rule', () => {
    const css = `.box { --width: 200px; width: var(--width); }
@media (min-width: 1280px) {
  .xl\\:bg-green-500 { --tw-bg-opacity: 1; background-color: rgb(34 197 94 / var(--tw-bg-opacity)) }
}`;
    const el = lowerCss(css, 'box xl:bg-green-500');
    expect(styleObject(el.base)).toEqual({ width: '200px' });
    expect(el.head.map((h) => [h.rule.media, styleObject(h.decls)])).toEqual([
      [['(min-width: 1280px)'], { 'background-color': '#22c55e' }],
    ]);
  });

  it('works with a variable set in a layer, and used in another through a media query', () => {
    const css = `@layer theme { :root { --color-blue-300: blue; } }
@layer utilities { .sm\\:bg-blue-300 { @media (width >= 40rem) { background-color: var(--color-blue-300); } } }`;
    const el = lowerCss(css, 'sm:bg-blue-300');
    expect(el.head.map((h) => [h.rule.media, styleObject(h.decls)])).toEqual([
      [['(min-width: 40rem)'], { 'background-color': '#0000ff' }],
    ]);
  });

  it('resolves variables used inside custom property definitions', () => {
    // Upstream asserts the resolved custom properties themselves; ours never emits them, so the
    // properties that consume them carry the check.
    const css = `:root { --color-red-500: red; --blur-sm: 8px; }
.from-red-500 {
  --tw-gradient-from: var(--color-red-500);
  --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to, transparent);
  background-image: linear-gradient(var(--tw-gradient-stops));
}
.blur-sm {
  --tw-blur: blur(var(--blur-sm));
  filter: var(--tw-blur,) var(--tw-drop-shadow,);
}`;
    expect(base(css, 'from-red-500')).toEqual({
      'background-image': 'linear-gradient(#ff0000, rgba(0, 0, 0, 0))',
    });
    // Upstream keeps `var(--tw-drop-shadow,)`; ours resolves the empty fallback away.
    expect(base(css, 'blur-sm')).toEqual({ filter: 'blur(8px)' });
  });

  it('uses fallback values when variable definition is not found', () => {
    const css = `.box {
  width: var(--undefined-width, 150px);
  height: var(--undefined-height, 200px);
  margin: var(--undefined-margin, 10px 20px);
}`;
    expect(base(css, 'box')).toEqual({ width: '150px', height: '200px', margin: '10px 20px' });
  });

  it('handles nested var() functions in fallbacks', () => {
    const css = `:root { --fallback-width: 300px; }
.box {
  width: var(--undefined-width, var(--fallback-width));
  height: var(--undefined-height, var(--also-undefined, 250px));
}`;
    expect(base(css, 'box')).toEqual({ width: '300px', height: '250px' });
  });

  it('handles deeply nested var() functions with complex parentheses', () => {
    const css = `:root { --primary: blue; --secondary: red; --fallback: green; --size: 20px; }
.box {
  color: var(--primary, var(--secondary, var(--fallback)));
  width: var(--size, calc(100px + var(--size, 20px)));
  border: var(--border-width, var(--border-style, var(--border-color, 1px solid black)));
  --r: 100;
  --b: 10;
  background: var(--bg-color, rgb(var(--r, 255), var(--g, 0), var(--b, 0)));
}`;
    // Upstream: color:blue, border:1px solid black, background:rgb(100,0,10) (hex here).
    expect(base(css, 'box')).toEqual({
      color: '#0000ff',
      width: '20px',
      border: '1px solid #000000',
      background: '#64000a',
    });
  });

  it('does not leak variables across sibling nested at-rules within the same rule', () => {
    const css = `.print_invert {
  @media print { --tw-invert: invert(100%); filter: var(--tw-invert, none); }
  @media screen { filter: var(--tw-invert, none); }
}`;
    const head = lowerCss(css, 'print_invert').head.map((h) => [h.rule.media, styleObject(h.decls)]);
    expect(head).toEqual([
      [['print'], { filter: 'invert(100%)' }],
      [['screen'], { filter: 'none' }],
    ]);
  });

  it('handles selectors with asterisks in attribute selectors', () => {
    // Upstream also checks rules on `input[type="*"]:hover` and `div:nth-child(2*n+1)`: we only
    // read rules that carry one of the element's classes, so those don't apply. Its
    // `.universal-with-class-*` is not a valid selector, and lightningcss drops it.
    const css = `* { --global-color: red; }
.test[data-attr="value*test"] { border-color: var(--global-color); }
.normal { color: var(--class-color); }`;
    const test = lowerCss(css, 'test');
    expect(test.head.map((h) => [h.rule.selector, styleObject(h.decls)])).toEqual([
      ['.test[data-attr="value*test"]', { 'border-color': '#ff0000' }],
    ]);
    // Upstream keeps `color: var(--class-color)`; ours drops what it can't resolve.
    expect(lowerCss(css, 'normal').base).toEqual([]);
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/resolve-calc-expressions.spec.ts
describe('resolve-calc-expressions', () => {
  it('resolves spacing calc expressions from tailwind v4', () => {
    const css = '.px-3{padding-inline:calc(0.25rem*3)} .py-2{padding-block:calc(0.25rem*2)}';
    // Upstream: padding-inline:0.75rem, padding-block:0.5rem (px and longhands here).
    expect(base(css, 'px-3')).toEqual({ 'padding-left': '12px', 'padding-right': '12px' });
    expect(base(css, 'py-2')).toEqual({ 'padding-top': '8px', 'padding-bottom': '8px' });
  });

  it('resolves calc expressions repeating decimals', () => {
    // Upstream: 33.33333333333333%; lightningcss rounds to 4 decimals, the same to any renderer.
    expect(base('.w-1\\/3 { width: calc(0.3333333333333333*100%); }', 'w-1/3')).toEqual({
      width: '33.3333%',
    });
  });

  it('does not modify complex calc expressions', () => {
    // `0.25rem*(3 + 1px)` adds a number to a length, so it is invalid and cannot fold: it passes
    // through as written (rem → px aside). Logical properties become physical sides, as for any
    // padding-inline or padding-block.
    const css = '.px-3{padding-inline:calc(0.25rem*(3 + 1px))} .py-2{padding-block:calc(0.25rem*(2 + 1px))}';
    expect(base(css, 'px-3')).toEqual({
      'padding-left': 'calc(4px*(3 + 1px))',
      'padding-right': 'calc(4px*(3 + 1px))',
    });
    expect(base(css, 'py-2')).toEqual({
      'padding-top': 'calc(4px*(2 + 1px))',
      'padding-bottom': 'calc(4px*(2 + 1px))',
    });
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/strip-empty-tailwind-vars.spec.ts
describe('strip-empty-tailwind-vars', () => {
  it('removes empty-fallback var(--tw-*,) refs from declaration values', () => {
    const css = `.tabular-nums {
  font-variant-numeric: var(--tw-ordinal,) var(--tw-slashed-zero,) tabular-nums var(--tw-numeric-fraction,);
}`;
    expect(base(css, 'tabular-nums')).toEqual({ 'font-variant-numeric': 'tabular-nums' });
  });

  it('resolves var() refs with non-empty fallbacks, and drops non --tw- empty-fallback refs', () => {
    // Upstream's stripper leaves both untouched for later passes. Through our whole lowering the
    // first resolves to its fallback, and the second, empty with nothing defining it, is dropped
    // (custom properties never reach our output).
    const css = `:root { --text-lg--line-height: calc(1.75 / 1.125); }
.thing {
  line-height: var(--tw-leading, var(--text-lg--line-height));
  color: var(--my-color,);
}`;
    expect(base(css, 'thing')).toEqual({ 'line-height': '1.55556' });
  });

  it('keeps the --tw-* value a rule defines for its own declarations', () => {
    // Upstream checks the --tw-border-style declaration survives in the AST; the observable
    // result here is that the rule's own value is used.
    const css = `.print_border-solid {
  @media print { --tw-border-style: solid; border-style: var(--tw-border-style,); }
}`;
    const head = lowerCss(css, 'print_border-solid').head;
    expect(head.map((h) => [h.rule.media, h.decls])).toEqual([
      [['print'], [{ prop: 'border-style', value: 'solid', important: false }]],
    ]);
  });

  it('print:border-solid leaves no empty-fallback var(--tw-*,) refs', async () => {
    const el = await lowered('print:border-solid');
    expect(JSON.stringify(el)).not.toMatch(/var\(--tw-/);
  });

  it('print:border-solid is clean: no --tw-* declarations and no var() left', async () => {
    const el = await lowered('print:border-solid');
    expect(el.base).toEqual([]);
    expect(el.head).toEqual([
      {
        selector: '.print\\:border-solid',
        media: ['print'],
        supports: [],
        declarations: [{ prop: 'border-style', value: 'solid', important: false }],
      },
    ]);
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/make-inline-styles-for.spec.ts
describe('make-inline-styles-for', () => {
  it('works in simple use case', () => {
    const css = '.bg-red-500 { background-color: #f56565; } .w-full { width: 100%; }';
    expect(base(css, 'bg-red-500 w-full')).toEqual({ 'background-color': '#f56565', width: '100%' });
  });

  it('does basic local variable resolution', () => {
    const css = `.btn {
  --btn-bg: #3490dc;
  --btn-text: #fff;
  background-color: var(--btn-bg);
  color: var(--btn-text);
  padding: 0.5rem 1rem;
  border-radius: 0.25rem;
}`;
    // Upstream: color #fff, padding 0.5rem 1rem, border-radius 0.25rem.
    expect(base(css, 'btn')).toEqual({
      'background-color': '#3490dc',
      color: '#ffffff',
      padding: '8px 16px',
      'border-radius': '4px',
    });
  });

  it('strips Tailwind v4 variant-stacking var() refs with empty fallbacks', () => {
    const css = `.tabular-nums {
  font-variant-numeric: var(--tw-ordinal,) var(--tw-slashed-zero,) var(--tw-numeric-figure,) tabular-nums var(--tw-numeric-fraction,);
}`;
    expect(base(css, 'tabular-nums')).toEqual({ 'font-variant-numeric': 'tabular-nums' });
  });

  it('drops user-authored empty-fallback var() refs (non --tw- prefix)', () => {
    // Upstream passes `var(--my-color,)` and `var(--brand,)` through, for a scope above to define.
    // Custom properties never reach our output, so declarations made only of them are dropped.
    const css = '.thing { color: var(--my-color,); background: var(--brand,) var(--tw-custom,); }';
    expect(lowerCss(css, 'thing').base).toEqual([]);
  });

  it('collapses outer --tw-* var() that becomes empty after inner --tw-* var() collapses', () => {
    const css = '.nested { font-variant-numeric: var(--tw-outer, var(--tw-inner,)) tabular-nums; }';
    expect(base(css, 'nested')).toEqual({ 'font-variant-numeric': 'tabular-nums' });
  });
});
