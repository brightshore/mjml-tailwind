import { describe, expect, it } from 'vitest';
import { attrsOf, doc, render } from './helpers.js';

describe('mobile variants', () => {
  it('maps mobile: and max-sm: to --responsive attributes', async () => {
    const { mjml, html } = await render(
      doc('<mj-text class="text-left text-base mobile:text-center max-sm:text-sm">Hi</mj-text>'),
    );
    expect(attrsOf(mjml, 'mj-text')).toEqual({
      align: 'left',
      'font-size': '16px',
      'line-height': '150%',
      'align--responsive': 'center',
      'font-size--responsive': '14px',
      'line-height--responsive': '142.86%',
    });
    expect(html).toContain('@media only screen and (max-width:479px)');
  });

  it('completes a partial mobile padding from the desktop value', async () => {
    const { mjml } = await render(doc('<mj-button href="#" class="px-8 py-3 max-sm:px-4">Go</mj-button>'));
    expect(attrsOf(mjml, 'mj-button')).toMatchObject({
      'inner-padding': '12px 32px',
      'inner-padding--responsive': '12px 16px',
    });
  });

  it('uses padding side attributes where MJML has them', async () => {
    const { mjml } = await render(
      '<mjml><mj-body><mj-section class="py-10 mobile:py-4"><mj-column><mj-text>x</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(attrsOf(mjml, 'mj-section')).toEqual({
      'padding-top': '40px',
      'padding-bottom': '40px',
      'padding-top--responsive': '16px',
      'padding-bottom--responsive': '16px',
    });
  });

  it('centres a block on phones with mobile:mx-auto', async () => {
    const { mjml } = await render(doc('<mj-button href="#" class="ml-0 mobile:mx-auto">Go</mj-button>'));
    expect(attrsOf(mjml, 'mj-button')).toMatchObject({ 'align--responsive': 'center' });
  });

  it('puts mobile styles MJML has no --responsive attribute for in a head rule at its breakpoint', async () => {
    const { mjml } = await render(doc('<mj-text class="mobile:uppercase">Hi</mj-text>'));
    expect(mjml).toContain(
      '@media only screen and (max-width:479px) {\n  .mjtw-1 > div { text-transform: uppercase !important; }\n}',
    );
  });

  it('combines dark and mobile into one valid media query', async () => {
    const { mjml } = await render(doc('<mj-text class="dark:max-sm:text-white">Hi</mj-text>'));
    expect(mjml).toContain(
      '@media only screen and (prefers-color-scheme: dark) and (max-width:479px) {\n  .mjtw-1 > div { color: #ffffff !important; }\n}',
    );
  });
});
