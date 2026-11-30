// Ports Maizzle's shorthandCss transformer tests. Upstream merges longhands already sitting in
// style attributes (postcss-merge-longhand). Ours happens while inlining classes on HTML inside
// mj-text: four equal-importance padding/margin sides collapse to a shorthand, and lightningcss
// merges border width/style/color. So each upstream style attribute becomes the classes that
// produce those longhands, and the case runs through `transform`.

import { describe, expect, it } from 'vitest';
import { finishDeclarations } from '../../src/core/lower.js';
import { doc, rewrite } from '../helpers.js';
import { lc } from './helpers.js';

/** The rewritten content of the one mj-text in a doc built from `html`. */
async function inline(html: string): Promise<string> {
  const { mjml, diagnostics } = await rewrite(doc(`<mj-text>${html}</mj-text>`));
  expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return /<mj-text>([\s\S]*)<\/mj-text>/.exec(mjml)?.[1] ?? '';
}

// Upstream: src/tests/transformers/shorthandCss.test.ts
describe('maizzle shorthandCss', () => {
  describe('basic', () => {
    it('converts longhand to shorthand', async () => {
      // margin-top/bottom 4px, margin-left/right 2px.
      const result = await inline('<p class="mt-1 mb-1 ml-0.5 mr-0.5">Text</p>');
      expect(result).toBe('<p style="margin: 4px 2px">Text</p>');
    });

    it('merges repeated identical style values on every element', async () => {
      const cls = 'pt-[4px] pr-[8px] pb-[4px] pl-[8px]';
      const result = await inline(`<p class="${cls}">A</p><span class="${cls}">B</span>`);
      expect(result).toBe('<p style="padding: 4px 8px">A</p><span style="padding: 4px 8px">B</span>');
    });

    it('finishDeclarations keeps blocks whose declarations are identical', () => {
      const bold = [{ prop: 'font-weight', value: '700', important: false }];
      expect(finishDeclarations(lc, [bold, [], bold])).toEqual([bold, [], bold]);
    });

    it('inlines distinct style values on sibling elements', async () => {
      const result = await inline(
        '<p class="pt-[4px] pr-[8px] pb-[4px] pl-[8px]">A</p><span class="p-[6px]">B</span>',
      );
      expect(result).toBe('<p style="padding: 4px 8px">A</p><span style="padding: 6px">B</span>');
    });
  });

  describe('margin shorthand', () => {
    it('converts margin longhand to shorthand', async () => {
      expect(await inline('<p class="mt-[10px] mr-[20px] mb-[10px] ml-[20px]">Text</p>')).toBe(
        '<p style="margin: 10px 20px">Text</p>',
      );
    });

    it('handles equal margins on all sides', async () => {
      expect(await inline('<p class="mt-[5px] mr-[5px] mb-[5px] ml-[5px]">Text</p>')).toBe(
        '<p style="margin: 5px">Text</p>',
      );
      expect(await inline('<p class="m-[5px]">Text</p>')).toBe('<p style="margin: 5px">Text</p>');
    });

    it('handles vertical/horizontal shorthand', async () => {
      expect(await inline('<p class="my-[10px] mx-[5px]">Text</p>')).toBe(
        '<p style="margin: 10px 5px">Text</p>',
      );
    });
  });

  describe('padding shorthand', () => {
    it('converts padding longhand to shorthand', async () => {
      expect(await inline('<p class="pt-[10px] pr-[20px] pb-[10px] pl-[20px]">Text</p>')).toBe(
        '<p style="padding: 10px 20px">Text</p>',
      );
    });

    it('handles equal padding on all sides', async () => {
      expect(await inline('<p class="pt-[5px] pr-[5px] pb-[5px] pl-[5px]">Text</p>')).toBe(
        '<p style="padding: 5px">Text</p>',
      );
    });
  });

  describe('border shorthand', () => {
    it('converts border longhand to shorthand', async () => {
      // #000 is written as six-digit hex.
      expect(await inline('<p class="border border-solid border-black">Text</p>')).toBe(
        '<p style="border: 1px solid #000000">Text</p>',
      );
    });

    it('converts four border sides to shorthand', async () => {
      expect(
        await inline('<p class="border-t border-r border-b border-l border-solid border-black">Text</p>'),
      ).toBe('<p style="border: 1px solid #000000">Text</p>');
    });

    it('keeps !important when merging border', async () => {
      expect(await inline('<p class="!border !border-solid !border-black">Text</p>')).toBe(
        '<p style="border: 1px solid #000000 !important">Text</p>',
      );
    });

    it('does not merge border with mixed !important', async () => {
      const result = await inline('<p class="!border-1 border-solid border-black">Text</p>');
      expect(result).not.toContain('border:');
      expect(result).toContain('border-width: 1px !important');
    });

    it('keeps per-side border widths', async () => {
      const result = await inline('<p class="border-x-2 border-y border-solid border-black">Text</p>');
      // Upstream keeps four longhands. lightningcss writes the equivalent shorthand plus per-side
      // widths: top and bottom 1px, left and right 2px.
      expect(result).toContain('border: 1px solid #000000; border-width: 1px 2px');
    });

    it('does not merge partial border longhand', async () => {
      expect(await inline('<p class="border-solid border-black">Text</p>')).toBe(
        '<p style="border-style: solid; border-color: #000000">Text</p>',
      );
    });
  });

  describe('edge cases', () => {
    it('handles elements without style attribute', async () => {
      expect(await inline('<p>Text</p>')).toBe('<p>Text</p>');
    });

    it('handles empty style attribute', async () => {
      // Upstream's serializer writes `<p style>`; we leave markup we don't rewrite as written.
      expect(await inline('<p style="">Text</p>')).toBe('<p style="">Text</p>');
    });

    it('preserves other CSS properties', async () => {
      const result = await inline('<p class="text-red-500 my-1 mx-0.5 text-sm">Text</p>');
      expect(result).toBe(
        '<p style="color: #fb2c36; margin: 4px 2px; font-size: 14px; line-height: 1.42857">Text</p>',
      );
    });

    it('does not modify when not all sides are specified', async () => {
      expect(await inline('<p class="mt-1 mb-1">Text</p>')).toBe(
        '<p style="margin-top: 4px; margin-bottom: 4px">Text</p>',
      );
      expect(await inline('<p class="pt-1 pr-1 pb-1">Text</p>')).toBe(
        '<p style="padding-top: 4px; padding-bottom: 4px; padding-right: 4px">Text</p>',
      );
    });

    it('does not merge sides that differ in !important', async () => {
      // Upstream's equivalent is the mixed-!important border case; ours applies it to padding.
      const result = await inline('<p class="!pt-1 pb-1 pl-1 pr-1">Text</p>');
      expect(result).not.toContain('padding:');
      expect(result).toContain('padding-top: 4px !important');
    });

    it('processes nested elements', async () => {
      expect(await inline('<div class="p-[10px]"><p class="m-[5px]">Text</p></div>')).toBe(
        '<div style="padding: 10px"><p style="margin: 5px">Text</p></div>',
      );
    });
  });
});

// Not ported from shorthandCss.test.ts:
// - postcss run counts (once per distinct value, no cross-call cache): postcss internals.
// - tags filter: a Maizzle option; we have no per-tag switch.
// - MSO conditional comments: we don't rewrite styles inside comments.
// - invalid CSS in an existing style attribute, and border longhands using custom properties:
//   we never merge author-written style attributes, and our own output never contains var().
// - Merging longhands already in an author's style attribute in general: we prepend our inlined
//   styles and leave the author's text as written.
