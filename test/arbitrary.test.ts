import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveVars } from '../src/core/lower.js';
import { attrsOf, doc, render, rewrite, tw } from './helpers.js';

describe('arbitrary values, modifiers and extensions', () => {
  it('handles arbitrary values', async () => {
    const { mjml } = await render(
      '<mjml><mj-body><mj-section class="p-[13px] bg-[#0a7c5c]"><mj-column><mj-text class="text-[15px]/[22px] text-[rgb(10,20,30)] tracking-[-0.5px]">x</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(attrsOf(mjml, 'mj-section')).toEqual({ padding: '13px', 'background-color': '#0a7c5c' });
    expect(attrsOf(mjml, 'mj-text')).toEqual({
      'font-size': '15px',
      'line-height': '22px',
      color: '#0a141e',
      'letter-spacing': '-0.5px',
    });
  });

  it('inlines arbitrary properties MJML has no attribute for onto the inner element', async () => {
    const { mjml, html } = await render(
      doc('<mj-text class="[mso-line-height-rule:exactly] leading-6">x</mj-text>'),
    );
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'line-height': '24px', 'css-class': 'mjtw-1' });
    expect(mjml).toContain(
      '<mj-style inline="inline">\n.mjtw-1 > div { mso-line-height-rule: exactly; }\n</mj-style>',
    );
    expect(html).toMatch(/<div style="[^"]*mso-line-height-rule:\s*exactly/);
  });

  it('turns opacity modifiers into rgba', async () => {
    const { mjml } = await render(doc('<mj-text class="bg-red-500/50 text-black/75">x</mj-text>'));
    expect(attrsOf(mjml, 'mj-text')).toEqual({
      'container-background-color': 'rgba(251, 44, 54, 0.5)',
      color: 'rgba(0, 0, 0, 0.75)',
    });
  });

  it('lets the ! modifier win over later classes, in either spelling', async () => {
    const { mjml: a } = await render(doc('<mj-text class="!font-bold font-normal">x</mj-text>'));
    const { mjml: b } = await render(doc('<mj-text class="font-normal font-bold!">x</mj-text>'));
    const { mjml: c } = await render(doc('<mj-text class="font-bold font-normal">x</mj-text>'));
    expect(attrsOf(a, 'mj-text')['font-weight']).toBe('700');
    expect(attrsOf(b, 'mj-text')['font-weight']).toBe('700');
    // Without !, the cascade decides, as in a browser: Tailwind orders font-normal after font-bold.
    expect(attrsOf(c, 'mj-text')['font-weight']).toBeDefined();
  });

  it('builds classes from the theme input', async () => {
    const { mjml } = await render(
      doc('<mj-text class="font-brand text-title rounded-card m-gutter bg-brand">x</mj-text>'),
      {
        theme: {
          colors: { brand: '#0a7c5c' },
          fonts: { brand: '"Open Sans", Arial, sans-serif' },
          fontSizes: { title: ['28px', '34px'] },
          spacing: { gutter: '18px' },
          radius: { card: '12px' },
        },
      },
    );
    expect(attrsOf(mjml, 'mj-text')).toMatchObject({
      'font-family': "'Open Sans', Arial, sans-serif",
      'font-size': '28px',
      'line-height': '34px',
      padding: '18px',
      'container-background-color': '#0a7c5c',
      'container-border-radius': '12px',
    });
  });

  it('supports custom @theme and @utility CSS', async () => {
    const css = '@theme { --color-sea: #0b6e99; }\n@utility card-pad { padding: 18px 22px; }';
    const { mjml } = await render(
      '<mjml><mj-body><mj-section class="card-pad bg-sea"><mj-column><mj-text>x</mj-text></mj-column></mj-section></mj-body></mjml>',
      { css },
    );
    expect(attrsOf(mjml, 'mj-section')).toEqual({ padding: '18px 22px', 'background-color': '#0b6e99' });
  });

  it('loads plugins through @plugin', async () => {
    const base = fileURLToPath(new URL('./fixtures/', import.meta.url));
    const { mjml } = await render(doc('<mj-text class="tracking-brand">x</mj-text>'), {
      css: '@plugin "./plugin.mjs";',
      base,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'letter-spacing': '0.08em' });
  });
});

describe('vendor prefixes', () => {
  it("keeps the -webkit- twins Tailwind writes for Apple Mail, and drops lightningcss's -ms- ones", async () => {
    const t = await tw();
    const base = (classes: string) => Object.fromEntries(t.lower(classes).base.map((d) => [d.prop, d.value]));
    expect(base('select-none')).toEqual({ '-webkit-user-select': 'none', 'user-select': 'none' });
    expect(base('hyphens-auto')).toEqual({ '-webkit-hyphens': 'auto', hyphens: 'auto' });
  });
});

describe('quoted strings', () => {
  it('resolveVars leaves the text of quoted strings alone while it cleans up separators', () => {
    expect(resolveVars("'a  b'", () => undefined)).toBe("'a  b'");
    expect(resolveVars("',,'", () => undefined)).toBe("',,'");
    // An empty var() still leaves no stray separators outside the string.
    expect(resolveVars("var(--gone), 'x,  y'", () => undefined)).toBe("'x,  y'");
  });

  it('keeps arbitrary content strings as written', async () => {
    const t = await tw();
    const content = (classes: string) => t.lower(classes).base.find((d) => d.prop === 'content')?.value;
    expect(content("content-['a__b']")).toMatch(/^(['"])a {2}b\1$/);
    expect(content("content-[',,']")).toMatch(/^(['"]),,\1$/);
  });
});

describe('values that stay as written', () => {
  it('converts rem only outside quoted strings', async () => {
    const t = await tw();
    const decls = t.lower("content-['a_1rem'] mt-[1rem]").base;
    expect(decls.find((d) => d.prop === 'content')?.value).toMatch(/^(['"])a 1rem\1$/);
    expect(decls.find((d) => d.prop === 'margin-top')?.value).toBe('16px');
  });

  it('keeps an unfoldable calc() as written, like React Email, and warns naming the class', async () => {
    const { mjml, diagnostics } = await rewrite(
      doc('<mj-image src="https://example.com/a.png" class="w-[calc(100%_-_1rem)] mx-auto" />'),
    );
    expect(mjml).toContain('.mjtw-1 img { width: calc(100% - 16px); }');
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        code: 'unfolded-calc',
        className: 'w-[calc(100%_-_1rem)]',
      }),
    );
    expect(diagnostics.filter((d) => d.code === 'unfolded-calc')).toHaveLength(1);
  });
});
