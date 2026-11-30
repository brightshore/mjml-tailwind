// Conformity with React Email's Tailwind specs (resend/react-email, MIT): which rules inline and
// which stay in the head, and how class names reach the head CSS. React Email keeps non-inlinable
// rules in a <style> block with `!important`; ours keeps them per rule in `head`, and
// renderRules adds `!important` when it writes the head <mj-style>.

import { describe, expect, it } from 'vitest';
import { classTokens, parseCss } from '../../src/core/css.js';
import { renderRules, retarget } from '../../src/core/fallback.js';
import { rewrite } from '../helpers.js';
import { lowered, styleObject } from './helpers.js';
import { lowerCss, lowerCssFor } from './react-email-helpers.js';

/** `tw.lower()` head entries as [selector, media, style]. */
const headOf = (el: Awaited<ReturnType<typeof lowered>>) =>
  el.head.map((h) => [h.selector, h.media, styleObject(h.declarations)]);

/** Head CSS for `tw.lower()` head entries, as renderRules writes it. */
const renderHead = (el: Awaited<ReturnType<typeof lowered>>) =>
  renderRules(
    el.head.map((h) => ({ selector: h.selector, media: h.media, decls: h.declarations })),
    true,
  );

// Ports packages/react-email/src/components/tailwind/utils/css/extract-rules-per-class.spec.ts
describe('extract-rules-per-class', () => {
  it('works with just inlinable utilities', async () => {
    const el = await lowered('text-center bg-red-500');
    // Upstream: background-color:var(--color-red-500), resolved later.
    expect(styleObject(el.base)).toEqual({ 'text-align': 'center', 'background-color': '#fb2c36' });
    expect(el.head).toEqual([]);
  });

  it('keeps every rule when a class is defined more than once', () => {
    // Upstream builds this with a plugin calling addComponents twice; the stylesheet it produces is
    // fed directly. Both rules apply, in order, so the later background wins.
    const css = `.box { border-radius: 0.5rem; background-color: #fff; padding: 1rem; }
.box { background-color: #fb2c36; }`;
    expect(styleObject(lowerCss(css, 'box').base)).toEqual({
      'border-radius': '8px',
      'background-color': '#fb2c36',
      padding: '16px',
    });
  });

  it('handles non-inlinable utilities', async () => {
    const el = await lowered('lg:w-1/2');
    expect(el.base).toEqual([]);
    // Upstream: `@media (width>=64rem){width:calc(1/2*100%)}`, folded later.
    expect(headOf(el)).toEqual([['.lg\\:w-1\\/2', ['(min-width: 64rem)'], { width: '50%' }]]);
  });

  it('handles a mix of inlinable and non-inlinable utilities', async () => {
    const el = await lowered('text-center bg-red-500 some-other-class w-full lg:w-1/2');
    expect(styleObject(el.base)).toEqual({
      'text-align': 'center',
      'background-color': '#fb2c36',
      width: '100%',
    });
    expect(headOf(el)).toEqual([['.lg\\:w-1\\/2', ['(min-width: 64rem)'], { width: '50%' }]]);
    // Upstream ignores the unknown class silently; ours reports it.
    expect(el.unknown).toEqual(['some-other-class']);
  });

  it('splits mixed rules (base + media) into inlinable base and non-inlinable media', () => {
    // Upstream: a plugin utility `@apply text-[green] sm:text-[darkgreen]`; this is its output.
    const el = lowerCss(
      '.text-body { color: green; @media (width >= 40rem) { color: darkgreen; } }',
      'text-body',
    );
    expect(styleObject(el.base)).toEqual({ color: '#008000' });
    expect(el.head.map((h) => [h.rule.media, styleObject(h.decls)])).toEqual([
      [['(min-width: 40rem)'], { color: '#006400' }],
    ]);
  });

  it('treats rules with pseudo-selectors as fully non-inlinable', () => {
    const el = lowerCss('.btn:hover { color: red; }', 'btn');
    expect(el.base).toEqual([]);
    expect(el.head.map((h) => [h.rule.selector, styleObject(h.decls)])).toEqual([
      ['.btn:hover', { color: '#ff0000' }],
    ]);
  });

  // Upstream classes dark: rules as non-inlinable; ours keeps them apart from the base too, in the
  // dark context that becomes MJML's --dark attributes. Both Tailwind shapes must agree.
  it.each([
    [
      '@media-wrapped (Tailwind >=4.3.3)',
      `@layer utilities {
  .bg-white { background-color: rgb(255, 255, 255); }
  .text-black { color: rgb(0, 0, 0); }
  @media (prefers-color-scheme: dark) {
    .dark\\:bg-black { background-color: rgb(0, 0, 0); }
    .dark\\:text-white { color: rgb(255, 255, 255); }
  }
}`,
    ],
    [
      '@media-nested (Tailwind <=4.3.2)',
      `@layer utilities {
  .bg-white { background-color: rgb(255, 255, 255); }
  .text-black { color: rgb(0, 0, 0); }
  .dark\\:bg-black { @media (prefers-color-scheme: dark) { background-color: rgb(0, 0, 0); } }
  .dark\\:text-white { @media (prefers-color-scheme: dark) { color: rgb(255, 255, 255); } }
}`,
    ],
  ])('treats %s dark rules as not inlinable', (_shape, css) => {
    const el = lowerCss(css, 'bg-white text-black dark:bg-black dark:text-white');
    expect(styleObject(el.base)).toEqual({ 'background-color': '#ffffff', color: '#000000' });
    expect(styleObject(el.dark)).toEqual({ 'background-color': '#000000', color: '#ffffff' });
    expect(el.head).toEqual([]);
  });

  it('does not emit a bare nested rule for group/peer marker classes', async () => {
    const el = await lowered('group group-hover:underline');
    expect(el.base).toEqual([]);
    expect(el.unknown).toEqual([]);
    expect(headOf(el)).toEqual([
      [
        ':is(:where(.group):hover .group-hover\\:underline)',
        ['(hover: hover)'],
        { 'text-decoration': 'underline' },
      ],
    ]);
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/sanitize-non-inlinable-rules.spec.ts
describe('sanitize-non-inlinable-rules', () => {
  it('inlines rules that can be inlined', async () => {
    // Upstream also marks the theme variables !important in its stylesheet; ours never emits them.
    const el = await lowered('bg-gray-900 text-red-300 text-lg');
    expect(styleObject(el.base)).toEqual({
      'background-color': '#101828',
      color: '#ffa3a3',
      'font-size': '18px',
      'line-height': '1.55556',
    });
    expect(el.head).toEqual([]);
  });

  it('handles CSS nesting in hover pseudo styles', async () => {
    const el = await lowered(
      'hover:text-sky-600 sm:focus:outline-none md:hover:bg-gray-100 lg:focus:underline',
    );
    expect(el.base).toEqual([]);
    // sm: is MJML's 480px here (upstream 40rem); var()s are resolved, text-decoration-line →
    // text-decoration.
    expect(headOf(el)).toEqual([
      ['.hover\\:text-sky-600:hover', ['(hover: hover)'], { color: '#0084cc' }],
      ['.sm\\:focus\\:outline-none:focus', ['(min-width: 480px)'], { 'outline-style': 'none' }],
      [
        '.md\\:hover\\:bg-gray-100:hover',
        ['(min-width: 48rem)', '(hover: hover)'],
        { 'background-color': '#f3f4f6' },
      ],
      ['.lg\\:focus\\:underline:focus', ['(min-width: 64rem)'], { 'text-decoration': 'underline' }],
    ]);
    expect(renderHead(el)).toContain(
      '@media (min-width: 48rem) and (hover: hover) {\n  .md\\:hover\\:bg-gray-100:hover { background-color: #f3f4f6 !important; }\n}',
    );
  });

  it('strips Tailwind v4 variant-stacking var() refs with empty fallbacks inside print: media queries', async () => {
    const el = await lowered('md:block print:invert');
    expect(JSON.stringify(el)).not.toMatch(/var\(|--tw-/);
    expect(headOf(el)).toEqual([
      ['.md\\:block', ['(min-width: 48rem)'], { display: 'block' }],
      ['.print\\:invert', ['print'], { filter: 'invert(100%)' }],
    ]);
  });

  it('keeps the explicit argument of print:invert', async () => {
    const el = await lowered('print:invert');
    expect(headOf(el)).toEqual([['.print\\:invert', ['print'], { filter: 'invert(100%)' }]]);
  });

  it('supports basic media query rules', async () => {
    const el = await lowered('sm:mx-auto sm:max-w-lg sm:rounded-lg md:px-10 md:py-12');
    expect(headOf(el)).toEqual([
      ['.sm\\:mx-auto', ['(min-width: 480px)'], { 'margin-left': 'auto', 'margin-right': 'auto' }],
      ['.sm\\:max-w-lg', ['(min-width: 480px)'], { 'max-width': '512px' }],
      ['.sm\\:rounded-lg', ['(min-width: 480px)'], { 'border-radius': '8px' }],
      ['.md\\:px-10', ['(min-width: 48rem)'], { 'padding-left': '40px', 'padding-right': '40px' }],
      ['.md\\:py-12', ['(min-width: 48rem)'], { 'padding-top': '48px', 'padding-bottom': '48px' }],
    ]);
    for (const line of renderHead(el)
      .split('\n')
      .filter((l) => l.includes(':') && l.includes('{ ')))
      expect(line).toMatch(/!important; \}$/);
  });
});

// Ports packages/react-email/src/components/tailwind/utils/css/separate-adjacent-closing-braces.spec.ts
// Upstream keeps `}}` out of its head CSS so templating languages don't read it as a closing tag.
describe('separate-adjacent-closing-braces', () => {
  const rule = (selector: string, media: string[], prop: string, value: string) => ({
    selector,
    media,
    decls: [{ prop, value, important: false }],
  });

  it('never closes two at-rule blocks with adjacent braces', () => {
    const css = renderRules(
      [
        rule('.a', ['(min-width: 40rem)'], 'color', 'red'),
        rule('.b', ['(prefers-color-scheme: dark)'], 'color', 'blue'),
      ],
      true,
    );
    expect(css).not.toMatch(/\}\}/);
    expect(css).toBe(
      '@media (min-width: 40rem) {\n  .a { color: red !important; }\n}\n' +
        '@media (prefers-color-scheme: dark) {\n  .b { color: blue !important; }\n}',
    );
  });

  it('never closes nested blocks with adjacent braces', () => {
    // Stacked media are joined into one query, so there is only ever one level of nesting.
    const css = renderRules(
      [rule('.a:hover', ['(min-width: 40rem)', '(hover: hover)'], 'color', 'red')],
      true,
    );
    expect(css).toBe(
      '@media (min-width: 40rem) and (hover: hover) {\n  .a:hover { color: red !important; }\n}',
    );
    expect(css).not.toMatch(/\}\}/);
  });

  it('does not touch closing braces inside strings', () => {
    const [node] = parseCss('.a{&::after{content:"}}"}}');
    expect(node?.type === 'rule' && node.children[0]?.type === 'rule' && node.children[0].decls).toEqual([
      { prop: 'content', value: '"}}"', important: false },
    ]);
  });

  it('does not touch closing braces inside url()', () => {
    const [node] = parseCss('.a{background:url("a}}b.png")}');
    expect(node?.type === 'rule' && node.decls).toEqual([
      { prop: 'background', value: 'url("a}}b.png")', important: false },
    ]);
  });

  it('leaves css without adjacent closing braces unchanged', () => {
    const css = renderRules([rule('.a', [], 'color', 'red'), rule('.b', [], 'color', 'blue')], true);
    expect(css).toBe('.a { color: red !important; }\n.b { color: blue !important; }');
  });
});

// Ports packages/react-email/src/components/tailwind/utils/compatibility/escape-class-name.spec.ts
// React Email escapes class names to build selectors; ours reads Tailwind's escaped selectors, so
// the ports check the inverse: an escaped selector names the raw class.
describe('escape-class-name', () => {
  it('reads an escaped first character', () => {
    expect(classTokens('.\\[min-height-').map((t) => t.name)).toEqual(['[min-height-']);
  });

  it('reads `min-height-[calc(25px+100%-20%*2/4)]` from its escaped selector', () => {
    const selector = '.min-height-\\[calc\\(25px\\+100\\%-20\\%\\*2\\/4\\)\\]';
    expect(classTokens(selector)).toEqual([
      { start: 0, end: selector.length, name: 'min-height-[calc(25px+100%-20%*2/4)]' },
    ]);
    expect(retarget(`${selector}:hover`, 'min-height-[calc(25px+100%-20%*2/4)]', '.mjtw-1')).toBe(
      '.mjtw-1:hover',
    );
  });
});

// Ports packages/react-email/src/components/tailwind/utils/compatibility/sanitize-class-name.spec.ts
// React Email renames classes to `min-height-calc25pxplus100pc-20pc_2_4` for its head CSS; ours
// gives the element a generated class instead, so no Tailwind escape reaches the email.
describe('sanitize-class-name', () => {
  it('replaces a class full of special characters with a plain generated one', async () => {
    const { mjml } = await rewrite(
      '<mjml><mj-body><mj-section><mj-column><mj-text class="hover:min-h-[calc(25px+100%-20%*2/4)]">x</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(mjml).toContain('.mjtw-1 > div:hover { min-height: calc(25px + 90%) !important; }');
    expect(mjml).toContain('css-class="mjtw-1"');
    expect(mjml).not.toMatch(/\\|min-h-\[/);
  });
});

// Found while porting extract-rules-per-class.spec.ts (the group marker case above).
describe('identical declaration blocks', () => {
  it('keeps declarations that two blocks share', async () => {
    const [first, second] = lowerCssFor('.a { color: red; }', [['a'], ['a']]);
    expect(first?.base).toEqual([{ prop: 'color', value: '#ff0000', important: false }]);
    expect(second?.base).toEqual([{ prop: 'color', value: '#ff0000', important: false }]);
    const el = await lowered('hover:underline focus:underline');
    expect(el.head.map((h) => styleObject(h.declarations))).toEqual([
      { 'text-decoration': 'underline' },
      { 'text-decoration': 'underline' },
    ]);
    const { mjml } = await rewrite(
      '<mjml><mj-body><mj-section><mj-column><mj-text class="text-red-500">x</mj-text><mj-text class="text-red-500">y</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(mjml.match(/color="#fb2c36"/g)).toHaveLength(2);
  });
});
