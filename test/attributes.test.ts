import { describe, expect, it } from 'vitest';
import { attrsOf, doc, render } from './helpers.js';

describe('classes become MJML attributes', () => {
  it('maps a button: colours, typography, radius, Tailwind padding as inner-padding', async () => {
    const { mjml, html } = await render(
      doc(
        '<mj-button href="https://example.com" class="bg-blue-600 text-white font-bold uppercase rounded-full px-8 py-3 text-lg tracking-wide">Go</mj-button>',
      ),
    );
    expect(attrsOf(mjml, 'mj-button')).toEqual({
      href: 'https://example.com',
      'background-color': '#155dfc',
      color: '#ffffff',
      'font-weight': '700',
      'text-transform': 'uppercase',
      'border-radius': '9999px',
      'inner-padding': '12px 32px',
      'font-size': '18px',
      'line-height': '155.56%',
      'letter-spacing': '0.025em',
    });
    expect(mjml).not.toContain('class=');
    expect(html).toContain('background:#155dfc');
  });

  it('maps margins on leaf blocks to MJML padding and backgrounds to the container', async () => {
    const { mjml } = await render(
      doc('<mj-text class="m-4 bg-gray-100 text-center text-gray-900">Hi</mj-text>'),
    );
    expect(attrsOf(mjml, 'mj-text')).toEqual({
      padding: '16px',
      'container-background-color': '#f3f4f6',
      align: 'center',
      color: '#101828',
    });
  });

  it('turns mx-auto into align="center" and keeps vertical margins as padding sides', async () => {
    const { mjml } = await render(
      doc('<mj-image src="https://example.com/a.png" class="mx-auto my-6 w-32" />'),
    );
    expect(attrsOf(mjml, 'mj-image')).toEqual({
      src: 'https://example.com/a.png',
      align: 'center',
      'padding-top': '24px',
      'padding-bottom': '24px',
      width: '128px',
    });
  });

  it('maps section padding, background and borders', async () => {
    const { mjml } = await render(
      `<mjml><mj-body><mj-section class="bg-white p-6 border border-gray-200 rounded-lg"><mj-column><mj-text>x</mj-text></mj-column></mj-section></mj-body></mjml>`,
    );
    expect(attrsOf(mjml, 'mj-section')).toEqual({
      'background-color': '#ffffff',
      padding: '24px',
      border: '1px solid #e5e7eb',
      'border-radius': '8px',
    });
  });

  it('completes a partial inner padding from MJML defaults', async () => {
    const { mjml } = await render(doc('<mj-button href="#" class="pt-4">Go</mj-button>'));
    expect(attrsOf(mjml, 'mj-button')['inner-padding']).toBe('16px 25px 10px');
  });

  it('leaves everything except class untouched', async () => {
    const source = doc(
      `<!-- {{#each items}} -->\n<mj-text   align="left"  css-class="keep" class="text-red-500" >{{ name }} <b>&amp;</b></mj-text>\n<!-- {{/each}} -->`,
    );
    const { mjml } = await render(source);
    expect(mjml).toBe(source.replace(' class="text-red-500"', ' color="#fb2c36"'));
  });
});
