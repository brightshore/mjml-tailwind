import { describe, expect, it } from 'vitest';
import { attrsOf, doc, render, rewrite } from './helpers.js';

describe('head-style fallbacks', () => {
  it('sends hover: to a head rule aimed at the button link', async () => {
    const { mjml, html, diagnostics } = await render(
      doc('<mj-button href="#" class="bg-red-500 hover:bg-red-600 focus:underline">Go</mj-button>'),
    );
    expect(attrsOf(mjml, 'mj-button')).toEqual({
      href: '#',
      'background-color': '#fb2c36',
      'css-class': 'mjtw-1',
    });
    expect(mjml).toContain('.mjtw-1 a:hover { background-color: #e40014 !important; }');
    expect(mjml).toContain('.mjtw-1 a:focus { text-decoration: underline !important; }');
    expect(html).toContain('.mjtw-1 a:hover');
    expect(html).toMatch(/class="mjtw-1"/);
    expect(diagnostics).toEqual([
      expect.objectContaining({ severity: 'info', code: 'head-style-fallback', tag: 'mj-button', line: 5 }),
    ]);
  });

  it('aims a button with no href at its paragraph', async () => {
    const { mjml } = await rewrite(doc('<mj-button class="hover:underline">Go</mj-button>'));
    expect(mjml).toContain('.mjtw-1 p:hover');
  });

  it('keeps other breakpoints as media rules on the inner element', async () => {
    const { mjml } = await render(doc('<mj-text class="text-base sm:text-lg">Hi</mj-text>'));
    expect(mjml).toContain(
      '@media (min-width: 480px) {\n  .mjtw-1 > div { font-size: 18px !important; line-height: 1.55556 !important; }\n}',
    );
  });

  it('inlines base styles that have no attribute, such as shadows and opacity', async () => {
    const { mjml, html } = await render(
      doc('<mj-image src="https://example.com/a.png" class="opacity-50" />'),
    );
    expect(mjml).toContain('.mjtw-1 img { opacity: 0.5; }');
    expect(html).toMatch(/<img[^>]*style="[^"]*opacity:\s*0\.5/);
  });

  it('adds to an existing css-class rather than replacing it', async () => {
    const { mjml } = await render(doc('<mj-text css-class="intro" class="hover:underline">Hi</mj-text>'));
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'css-class': 'intro mjtw-1' });
  });

  it('numbers generated classes per template, in source order', async () => {
    const { mjml } = await render(
      doc(
        '<mj-text class="hover:underline">a</mj-text>\n<mj-text>b</mj-text>\n<mj-text class="sm:uppercase">c</mj-text>',
      ),
    );
    expect(mjml).toContain('css-class="mjtw-1"');
    expect(mjml).toContain('css-class="mjtw-2"');
  });

  it('adds the head styles to an existing mj-head, or creates one', async () => {
    const withHead = await rewrite(
      doc('<mj-text class="hover:underline">a</mj-text>', '<mj-title>T</mj-title>'),
    );
    expect(withHead.mjml).toMatch(
      /<mj-head><mj-title>T<\/mj-title><mj-style>[\s\S]*<\/mj-style>\n<\/mj-head>/,
    );
    const without = await rewrite(doc('<mj-text class="hover:underline">a</mj-text>'));
    expect(without.mjml).toMatch(/^<mjml>\n<mj-head>\n<mj-style>/);
  });

  it('targets sections and columns themselves', async () => {
    const { mjml } = await render(
      '<mjml><mj-body><mj-section class="sm:bg-white"><mj-column class="shadow-sm"><mj-text>x</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(mjml).toContain('.mjtw-1 { background-color: #ffffff !important; }');
    expect(mjml).toMatch(/\.mjtw-2 \{ box-shadow: [^}]+; \}/);
  });
});
