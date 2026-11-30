// Ports Maizzle's sixHex transformer tests. Upstream expands three-digit hex in the HTML bgcolor
// and color attributes. Ours is a value convention: every opaque colour we write, into an MJML
// attribute or an inlined style, is lowercase six-digit hex. So each case puts the colour in a
// class on an MJML tag (attributes) or on HTML inside mj-table/mj-text (inline styles).

import { describe, expect, it } from 'vitest';
import { attrsOf, doc, rewrite } from '../helpers.js';

async function mjml(body: string): Promise<string> {
  return (await rewrite(doc(body))).mjml;
}

// Upstream: src/tests/transformers/sixHex.test.ts
describe('maizzle sixHex', () => {
  describe('basic', () => {
    it('expands 3-digit hex in a background colour', async () => {
      const out = await mjml('<mj-button class="bg-[#fff]">x</mj-button>');
      expect(attrsOf(out, 'mj-button')['background-color']).toBe('#ffffff');
    });

    it('expands 3-digit hex in color', async () => {
      const out = await mjml('<mj-text class="text-[#000]">x</mj-text>');
      expect(attrsOf(out, 'mj-text').color).toBe('#000000');
    });

    it('expands mixed-case hex', async () => {
      const out = await mjml('<mj-button class="bg-[#fFa]">x</mj-button>');
      expect(attrsOf(out, 'mj-button')['background-color']).toBe('#ffffaa');
    });

    it('leaves 6-digit hex unchanged', async () => {
      const out = await mjml('<mj-button class="bg-[#ffffff]">x</mj-button>');
      expect(attrsOf(out, 'mj-button')['background-color']).toBe('#ffffff');
    });

    it('writes a colour keyword as six-digit hex', async () => {
      const out = await mjml('<mj-button class="bg-[red]">x</mj-button>');
      expect(attrsOf(out, 'mj-button')['background-color']).toBe('#ff0000');
    });

    it('handles both attributes on same element', async () => {
      const out = await mjml('<mj-button class="bg-[#abc] text-[#def]">x</mj-button>');
      const attrs = attrsOf(out, 'mj-button');
      expect(attrs['background-color']).toBe('#aabbcc');
      expect(attrs.color).toBe('#ddeeff');
    });
  });

  describe('edge cases', () => {
    it('handles a document with no classes', async () => {
      const source = doc('<mj-text>x</mj-text>');
      expect((await rewrite(source)).mjml).toBe(source);
    });

    it('ignores colours written by the author', async () => {
      // Upstream leaves `style="color: #fff"` alone; we leave the author's style text as written,
      // putting ours in front of it.
      const out = await mjml(
        '<mj-table><tr><td class="font-bold" style="color: #fff">x</td></tr></mj-table>',
      );
      expect(out).toContain('<td style="font-weight: 700; color: #fff">x</td>');
    });

    it('handles nested elements', async () => {
      const out = await mjml(
        '<mj-table><tr><td class="bg-[#abc]"><font class="text-[#def]">test</font></td></tr></mj-table>',
      );
      expect(out).toContain(
        '<tr><td style="background-color: #aabbcc"><font style="color: #ddeeff">test</font></td></tr>',
      );
    });

    it('does not expand 2-digit values', async () => {
      const out = await mjml('<mj-text><p class="bg-[#ff]">x</p></mj-text>');
      expect(out).toContain('#ff');
      expect(out).not.toContain('#ffff');
    });
  });
});
