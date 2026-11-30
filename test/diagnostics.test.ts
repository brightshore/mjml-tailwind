import { describe, expect, it } from 'vitest';
import { assertNoErrors, createMjmlTailwind, formatDiagnostic, MjmlTailwindError } from '../src/index.js';
import { doc, render, rewrite } from './helpers.js';

describe('diagnostics', () => {
  it('reports unknown classes with the line and column of the class itself', async () => {
    const source =
      '<mjml>\n  <mj-body>\n    <mj-section>\n      <mj-column>\n        <mj-text class="p-4 text-bogus-500">Hi</mj-text>';
    const { diagnostics, mjml } = await rewrite(`${source}</mj-column></mj-section></mj-body></mjml>`, {
      filename: 'welcome.mjml',
    });
    expect(diagnostics).toEqual([
      {
        severity: 'error',
        code: 'unknown-class',
        message: 'Unknown class "text-bogus-500" on <mj-text>: Tailwind generated nothing for it.',
        tag: 'mj-text',
        line: 5,
        column: 29,
        className: 'text-bogus-500',
        filename: 'welcome.mjml',
      },
    ]);
    expect(formatDiagnostic(diagnostics[0] as never)).toBe(
      'welcome.mjml:5:29 error unknown-class Unknown class "text-bogus-500" on <mj-text>: Tailwind generated nothing for it.',
    );
    // The known classes are still applied.
    expect(mjml).toContain('<mj-text padding="16px">');
  });

  it('rejects template markers inside class and leaves the attribute for MJML to refuse', async () => {
    const source = doc("<mj-text class=\"p-4 {{ isUrgent ? 'text-red-500' : '' }}\">Hi</mj-text>");
    const { diagnostics, mjml } = await rewrite(source);
    expect(diagnostics).toEqual([
      expect.objectContaining({ severity: 'error', code: 'dynamic-class', line: 5, column: 10 }),
    ]);
    expect(mjml).toBe(source);
  });

  it('rejects class on tags with nothing to style', async () => {
    const { diagnostics } = await rewrite(
      doc(
        '<mj-text>x</mj-text>',
        '<mj-attributes><mj-class name="big" class="text-lg" /></mj-attributes><mj-title class="p-2">T</mj-title>',
      ),
    );
    expect(diagnostics.map((d) => [d.code, d.tag])).toEqual([
      ['unsupported-on-tag', 'mj-class'],
      ['unsupported-on-tag', 'mj-title'],
    ]);
  });

  it('rejects class on components MJML does not know, unless they are registered', async () => {
    const source = doc('<mj-badge class="bg-red-500 text-white">New</mj-badge>');
    const unknown = await rewrite(source);
    expect(unknown.diagnostics).toEqual([
      expect.objectContaining({ code: 'unsupported-on-tag', tag: 'mj-badge' }),
    ]);
    const registered = await rewrite(source, {
      components: {
        'mj-badge': { endingTag: true, allowedAttributes: { 'background-color': 'color', color: 'color' } },
      },
    });
    expect(registered.diagnostics).toEqual([]);
    expect(registered.mjml).toContain('<mj-badge background-color="#fb2c36" color="#ffffff">New</mj-badge>');
  });

  it('errors on mj-raw styles, which have no element to carry a head rule', async () => {
    const { diagnostics } = await rewrite(doc('<mj-raw class="p-4"><p>x</p></mj-raw>'));
    expect(diagnostics).toEqual([expect.objectContaining({ code: 'unsupported-on-tag', tag: 'mj-raw' })]);
  });

  it('warns when a class replaces an attribute the author wrote', async () => {
    const { diagnostics, mjml } = await rewrite(
      doc('<mj-text color="#000000" class="text-white">x</mj-text>'),
    );
    expect(mjml).toContain('<mj-text color="#ffffff">');
    expect(diagnostics).toEqual([
      expect.objectContaining({
        severity: 'warning',
        code: 'class-overrides-attribute',
        line: 5,
        column: 10,
      }),
    ]);
  });

  it('grades head-style fallbacks by onUnsupported', async () => {
    const source = doc('<mj-text class="hover:underline">x</mj-text>');
    const severity = async (onUnsupported?: 'fallback' | 'warn' | 'error') =>
      (await rewrite(source, onUnsupported ? { onUnsupported } : {})).diagnostics.map((d) => d.severity);
    expect(await severity()).toEqual(['info']);
    expect(await severity('warn')).toEqual(['warning']);
    expect(await severity('error')).toEqual(['error']);
  });

  it('assertNoErrors throws with every error listed', async () => {
    const result = await rewrite(doc('<mj-text class="nope-1 nope-2">x</mj-text>'));
    expect(() => assertNoErrors(result)).toThrow(MjmlTailwindError);
    expect(() => assertNoErrors(result)).toThrow(/nope-1[\s\S]*nope-2/);
  });

  it('reports a missing <mjml> root when head styles are needed', async () => {
    const { diagnostics } = await rewrite('<mj-text class="hover:underline">x</mj-text>');
    expect(diagnostics.map((d) => d.code)).toContain('invalid-source');
  });
});

describe('in-place attribute edits keep the template valid', () => {
  const theme = { theme: { fonts: { body: '"Helvetica Neue", Arial, sans-serif' } } };

  it('respects single quotes, double quotes and unquoted values', async () => {
    const { mjml } = await render(
      doc(
        `<mj-text font-family='Arial' color=#000000 css-class='intro' class="font-body text-white hover:underline"><p style='color:red' class="font-body">x</p></mj-text>`,
      ),
      theme,
    );
    expect(mjml).toContain(
      `<mj-text font-family='&#39;Helvetica Neue&#39;, Arial, sans-serif' color="#ffffff" css-class='intro mjtw-1'>`,
    );
    expect(mjml).toContain(
      `<p style='font-family: &#39;Helvetica Neue&#39;, Arial, sans-serif; color:red'>x</p>`,
    );
  });
});

describe('known classes email cannot use', () => {
  it('warns, rather than calling them unknown, for group markers, container queries and starting styles', async () => {
    const { diagnostics } = await rewrite(
      doc('<mj-text class="group @sm:underline starting:opacity-0 group-hover:underline">x</mj-text>'),
    );
    expect(diagnostics.map((d) => [d.severity, d.code, d.className])).toEqual([
      ['info', 'head-style-fallback', undefined],
      ['warning', 'unsupported-on-tag', 'group'],
      ['warning', 'unsupported-on-tag', '@sm:underline'],
      ['warning', 'unsupported-on-tag', 'starting:opacity-0'],
    ]);
  });
});

describe('author text in rewritten attributes', () => {
  it('keeps quotes inside markers in the author part of a merged style or css-class', async () => {
    const { mjml } = await rewrite(
      doc(
        `<mj-text css-class="{{ pick "a" }}" class="hover:underline"><p style="color: {{ c "x" }}" class="font-bold">x</p><p style='margin: {{ m 'y' }}' class="content-['don\\'t']">y</p></mj-text>`,
      ),
    );
    expect(mjml).toContain(`<mj-text css-class="{{ pick "a" }} mjtw-1">`);
    expect(mjml).toContain(`<p style="font-weight: 700; color: {{ c "x" }}">x</p>`);
    expect(mjml).toContain(`<p style='content: "don&#39;t"; margin: {{ m 'y' }}'>y</p>`);
  });
});

describe('marker classes across templates', () => {
  it('never lets group own a group-hover rule left in the build by an earlier template', async () => {
    const instance = await createMjmlTailwind({ filename: 'marker-across-templates.mjml' });
    await instance.transform(doc('<mj-text class="group-hover:underline">a</mj-text>'));
    const { mjml, diagnostics } = await instance.transform(doc('<mj-text class="group">b</mj-text>'));
    expect(diagnostics.map((d) => [d.severity, d.code, d.className])).toEqual([
      ['warning', 'unsupported-on-tag', 'group'],
    ]);
    expect(mjml).not.toContain('<mj-style');
  });
});
