import { describe, expect, it } from 'vitest';
import { doc, render, rewrite } from './helpers.js';

describe('class on HTML inside ending tags', () => {
  it('inlines classes on HTML in mj-text, keeping markers and everything else as written', async () => {
    const body =
      '<mj-text>\n  <h1 class="text-2xl font-bold text-gray-900">Hello {{ firstName }}</h1>\n  <ul>{{#each items}}<li class="py-1" data-id="{{ id }}">{{ this.name }}</li>{{/each}}</ul>\n  <!-- <p class="not-a-class">comment</p> -->\n</mj-text>';
    const { mjml, html } = await render(doc(body));
    expect(mjml).toBe(
      doc(
        '<mj-text>\n  <h1 style="color: #101828; font-size: 24px; font-weight: 700; line-height: 1.33333">Hello {{ firstName }}</h1>\n  <ul>{{#each items}}<li style="padding-top: 4px; padding-bottom: 4px" data-id="{{ id }}">{{ this.name }}</li>{{/each}}</ul>\n  <!-- <p class="not-a-class">comment</p> -->\n</mj-text>',
      ),
    );
    expect(html).toContain(
      '<h1 style="color: #101828; font-size: 24px; font-weight: 700; line-height: 1.33333">',
    );
  });

  it('merges with an existing style attribute, the author style last so it still wins', async () => {
    const { mjml } = await render(
      doc('<mj-text><span class="underline font-bold" style="color:red">x</span></mj-text>'),
    );
    expect(mjml).toContain('<span style="font-weight: 700; text-decoration: underline; color:red">x</span>');
  });

  it('inlines classes on HTML in mj-button', async () => {
    const { mjml } = await render(
      doc('<mj-button href="#">Read <span class="font-bold italic">{{ title }}</span></mj-button>'),
    );
    expect(mjml).toContain('<span style="font-style: italic; font-weight: 700">{{ title }}</span>');
  });

  it('inlines classes on HTML in mj-table', async () => {
    const { mjml } = await render(
      doc(
        '<mj-table><tr class="bg-gray-100">{{#each rows}}<td class="px-2 text-right">{{ amount }}</td>{{/each}}</tr></mj-table>',
      ),
    );
    expect(mjml).toContain(
      '<tr style="background-color: #f3f4f6">{{#each rows}}<td style="text-align: right; padding-left: 8px; padding-right: 8px">{{ amount }}</td>{{/each}}</tr>',
    );
  });

  it('writes four equal-importance padding sides as one shorthand', async () => {
    const { mjml } = await render(
      doc('<mj-table><tr><td class="px-2 py-3 font-bold">x</td></tr></mj-table>'),
    );
    expect(mjml).toContain('<td style="padding: 12px 8px; font-weight: 700">x</td>');
  });

  it('inlines classes on HTML in mj-raw and leaves its <style> alone', async () => {
    const { mjml } = await render(
      doc('<mj-raw><style>.x { color: red }</style><div class="text-center">{{> footer }}</div></mj-raw>'),
    );
    expect(mjml).toContain(
      '<mj-raw><style>.x { color: red }</style><div style="text-align: center">{{> footer }}</div></mj-raw>',
    );
  });

  it('moves hover:, sm: and dark: on HTML into head rules with a generated class', async () => {
    const { mjml } = await render(
      doc(
        '<mj-text><a href="{{ url }}" class="text-blue-600 hover:underline dark:text-blue-300">Open</a></mj-text>',
      ),
    );
    expect(mjml).toContain('<a href="{{ url }}" class="mjtw-1" style="color: #155dfc">Open</a>');
    expect(mjml).toContain('.mjtw-1:hover { text-decoration: underline !important; }');
    expect(mjml).toContain(
      '@media (prefers-color-scheme: dark) {\n  .mjtw-1 { color: #90c5ff !important; }\n}',
    );
  });

  it('reports template markers inside an HTML class', async () => {
    const { diagnostics } = await rewrite(doc('<mj-text><p class="{{ cls }}">x</p></mj-text>'));
    expect(diagnostics).toEqual([expect.objectContaining({ code: 'dynamic-class', tag: 'p', line: 5 })]);
  });

  it('reports unknown classes on HTML', async () => {
    const { diagnostics } = await rewrite(doc('<mj-text><p class="text-nope">x</p></mj-text>'));
    expect(diagnostics).toEqual([
      expect.objectContaining({ code: 'unknown-class', tag: 'p', className: 'text-nope' }),
    ]);
  });

  it('leaves mj-style and mj-title content alone', async () => {
    const source = doc(
      '<mj-text>x</mj-text>',
      '<mj-title>a <b class="p-2">b</b></mj-title><mj-style>.a { color: red }</mj-style>',
    );
    const { mjml, diagnostics } = await rewrite(source);
    expect(mjml).toBe(source);
    expect(diagnostics).toEqual([]);
  });
});

describe('quotes in generated attribute values', () => {
  it('escapes double quotes rather than changing the CSS', async () => {
    const { mjml, html } = await render(doc(`<mj-text><p class="content-['don\\'t']">x</p></mj-text>`));
    expect(mjml).toContain('<p style="content: &quot;don\'t&quot;">x</p>');
    expect(html).toContain("content: &quot;don't&quot;");
  });

  it("escapes a single-quoted attribute's own quote", async () => {
    const { mjml } = await render(
      doc(`<mj-text><span style='color:red' class="font-body">x</span></mj-text>`),
      { theme: { fonts: { body: '"Open Sans", Arial' } } },
    );
    expect(mjml).toContain(`<span style='font-family: &#39;Open Sans&#39;, Arial; color:red'>x</span>`);
  });
});

describe("the author's text in merged attributes", () => {
  it('keeps the spacing of an existing style and css-class', async () => {
    const { mjml } = await rewrite(
      doc(
        '<mj-text css-class="intro " class="hover:underline"><p style="  color: red;  " class="font-bold">x</p></mj-text>',
      ),
    );
    expect(mjml).toContain('<mj-text css-class="intro mjtw-1">');
    expect(mjml).toContain('<p style="font-weight: 700;   color: red;  ">x</p>');
  });
});
