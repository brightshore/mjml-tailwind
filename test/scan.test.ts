import { describe, expect, it } from 'vitest';
import { lineLocator, scanMjml } from '../src/core/scan.js';
import { MJML_COMPONENTS } from '../src/generated/mjml-attributes.js';

const scan = (source: string) => scanMjml(source, (name) => MJML_COMPONENTS[name]?.endingTag ?? false);
const tagNames = (source: string) => scan(source).tags.map((t) => t.name);

describe('scanner', () => {
  it('skips comments and CDATA', () => {
    expect(
      tagNames('<mjml><!-- <mj-text class="a"> --><![CDATA[<mj-image class="b">]]><mj-body/></mjml>'),
    ).toEqual(['mj-body']);
  });

  it('reads attributes with markers, quotes and > inside values', () => {
    const [tag] = scan(
      '<mj-button href="{{ url }}" title=\'a > b\' class="p-4" {{#if x}}rel="noopener"{{/if}}>Go</mj-button>',
    ).tags;
    expect(tag?.attrs.map((a) => [a.name, a.value])).toEqual([
      ['href', '{{ url }}'],
      ['title', 'a > b'],
      ['class', 'p-4'],
      ['rel', 'noopener'],
    ]);
  });

  it('treats markers in text as opaque, even with < in them', () => {
    expect(tagNames('<mjml><mj-body>{{#if a < b}}<mj-section/>{{/if}}</mj-body></mjml>')).toEqual([
      'mj-body',
      'mj-section',
    ]);
  });

  it('records HTML start tags with class inside ending tags, but not inside mj-style', () => {
    const result = scan(
      '<mjml><mj-head><mj-style>.a{} <b class="x"></mj-style></mj-head><mj-body><mj-text><p class="a"><br/><i>y</i></p></mj-text></mj-body></mjml>',
    );
    expect(result.tags.map((t) => `${t.kind}:${t.name}`)).toEqual([
      'mj:mj-head',
      'mj:mj-style',
      'mj:mj-body',
      'mj:mj-text',
      'html:p',
    ]);
    expect(result.tags.at(-1)?.component).toBe('mj-text');
  });

  it('knows where the head closes', () => {
    const source = '<mjml><mj-head><mj-title>x</mj-title></mj-head><mj-body/></mjml>';
    expect(scan(source).headClose).toBe(source.indexOf('</mj-head>'));
  });

  it('locates offsets as 1-based lines and columns', () => {
    const at = lineLocator('ab\ncd\n\nef');
    expect(at(0)).toEqual({ line: 1, column: 1 });
    expect(at(4)).toEqual({ line: 2, column: 2 });
    expect(at(7)).toEqual({ line: 4, column: 1 });
  });
});

describe('markers inside quoted attribute values', () => {
  it('does not end the value at a quote inside a marker', () => {
    const [tag] = scan(
      '<mj-button href="{{ helper ">" }}" title=\'{{{ raw \'x\' }}}\' class="p-4">Go</mj-button>',
    ).tags;
    expect(tag?.attrs.map((a) => [a.name, a.value])).toEqual([
      ['href', '{{ helper ">" }}'],
      ['title', "{{{ raw 'x' }}}"],
      ['class', 'p-4'],
    ]);
  });
});

describe('closing tags', () => {
  it('does not end mj-text content at a closing tag that only shares its prefix', () => {
    const result = scan(
      '<mjml><mj-body><mj-text>a</mj-text-note><p class="x">b</p></mj-text></mj-body></mjml>',
    );
    expect(result.tags.map((t) => `${t.kind}:${t.name}`)).toContain('html:p');
  });

  it('runs raw <style> text to its complete closing tag', () => {
    const result = scan(
      '<mjml><mj-body><mj-raw><style>.a { content: "</style-note><b class=\'c\'>" }</style><p class="d">x</p></mj-raw></mj-body></mjml>',
    );
    expect(result.tags.filter((t) => t.kind === 'html').map((t) => t.name)).toEqual(['p']);
  });
});
