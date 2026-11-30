import { describe, expect, it } from 'vitest';
import { attrsOf, doc, render } from './helpers.js';

const theme = { colors: { primary: { light: '#2563eb', dark: '#60a5fa' }, ink: '#111827' } };

describe('dark mode', () => {
  it('maps dark: to --dark attributes and switches on support-dark-mode', async () => {
    const { mjml, html } = await render(doc('<mj-text class="text-gray-900 dark:text-white">Hi</mj-text>'));
    expect(attrsOf(mjml, 'mj-text')).toEqual({ color: '#101828', 'color--dark': '#ffffff' });
    expect(attrsOf(mjml, 'mjml')).toEqual({ 'support-dark-mode': 'true' });
    expect(html).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*color: #ffffff !important/);
  });

  it('keeps an existing support-dark-mode attribute as written', async () => {
    const source = doc('<mj-text class="dark:text-white">Hi</mj-text>').replace(
      '<mjml>',
      '<mjml support-dark-mode="true">',
    );
    const { mjml } = await render(source);
    expect(mjml.match(/support-dark-mode/g)).toHaveLength(1);
  });

  it('gives theme colors their dark twin automatically', async () => {
    const { mjml } = await render(doc('<mj-button href="#" class="bg-primary text-white">Go</mj-button>'), {
      theme,
    });
    expect(attrsOf(mjml, 'mj-button')).toMatchObject({
      'background-color': '#2563eb',
      'background-color--dark': '#60a5fa',
      color: '#ffffff',
    });
    expect(attrsOf(mjml, 'mj-button')).not.toHaveProperty('color--dark');
  });

  it('applies the dark twin through opacity modifiers', async () => {
    const { mjml } = await render(doc('<mj-text class="bg-primary/50">Hi</mj-text>'), { theme });
    expect(attrsOf(mjml, 'mj-text')).toEqual({
      'container-background-color': 'rgba(37, 99, 235, 0.5)',
      'container-background-color--dark': 'rgba(96, 165, 250, 0.5)',
    });
  });

  it('lets an explicit dark: class win over the automatic twin', async () => {
    const { mjml } = await render(
      doc('<mj-button href="#" class="bg-primary dark:bg-red-500">Go</mj-button>'),
      {
        theme,
      },
    );
    expect(attrsOf(mjml, 'mj-button')['background-color--dark']).toBe('#fb2c36');
  });

  it('leaves palette colors and single-value theme colors alone', async () => {
    const { mjml } = await render(doc('<mj-text class="text-ink bg-red-500">Hi</mj-text>'), { theme });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ color: '#111827', 'container-background-color': '#fb2c36' });
    expect(mjml).not.toContain('support-dark-mode');
  });

  it('can be switched off', async () => {
    const { mjml } = await render(doc('<mj-button href="#" class="bg-primary">Go</mj-button>'), {
      theme,
      autoDark: false,
    });
    expect(attrsOf(mjml, 'mj-button')).not.toHaveProperty('background-color--dark');
  });

  it('colors borders in dark mode through border-color--dark', async () => {
    const { mjml } = await render(
      doc('<mj-button href="#" class="border-2 border-gray-200 dark:border-gray-700">Go</mj-button>'),
    );
    expect(attrsOf(mjml, 'mj-button')).toMatchObject({
      border: '2px solid #e5e7eb',
      'border-color--dark': '#364153',
    });
  });

  it('puts dark styles MJML has no --dark attribute for in a head rule', async () => {
    const { mjml, html } = await render(doc('<mj-text class="dark:font-bold">Hi</mj-text>'));
    expect(attrsOf(mjml, 'mj-text')).toEqual({ 'css-class': 'mjtw-1' });
    expect(mjml).toContain(
      '<mj-style>\n@media (prefers-color-scheme: dark) {\n  .mjtw-1 > div { font-weight: 700 !important; }\n}\n</mj-style>',
    );
    expect(html).toContain('.mjtw-1 > div { font-weight: 700 !important; }');
  });
});

describe('automatic dark twins and the cascade', () => {
  it('gives no dark twin to a theme color another class overrides', async () => {
    const { mjml } = await render(doc('<mj-text class="text-primary !text-[#111111]">Hi</mj-text>'), {
      theme,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ color: '#111111' });
  });

  it('still gives the winning theme color its twin', async () => {
    const { mjml } = await render(doc('<mj-text class="text-[#111111] !text-primary">Hi</mj-text>'), {
      theme,
    });
    expect(attrsOf(mjml, 'mj-text')).toEqual({ color: '#2563eb', 'color--dark': '#60a5fa' });
  });
});
