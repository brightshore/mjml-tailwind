import { readdirSync, readFileSync } from 'node:fs';
import mjml2html from 'mjml';
import { describe, expect, it } from 'vitest';
import { assertNoErrors } from '../src/index.js';
import { tw } from './helpers.js';

const dir = new URL('../examples/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');
const config = JSON.parse(read('mjml-tailwind.config.json'));
const names = readdirSync(dir)
  .filter((f) => f.endsWith('.mjml') && !f.endsWith('.out.mjml'))
  .map((f) => f.slice(0, -'.mjml'.length));

describe('examples (run npm run build && npm run gen:examples to refresh)', () => {
  it('has the button, card and list examples', () => {
    expect(names.sort()).toEqual(['button', 'card', 'list']);
  });

  for (const name of names) {
    it(`${name}: rewritten MJML and rendered HTML match the checked-in files`, async () => {
      const result = assertNoErrors(
        await (await tw(config)).transform(read(`${name}.mjml`), { filename: `${name}.mjml` }),
      );
      expect(result.mjml).toBe(read(`${name}.out.mjml`));
      const { html } = await mjml2html(result.mjml, { validationLevel: 'strict' });
      expect(html).toBe(read(`${name}.html`));
    });
  }

  it('list: leaves the {{#each}} markers exactly where they were', () => {
    const source = read('list.mjml');
    const out = read('list.out.mjml');
    for (const marker of source.match(/\{\{[^}]*\}\}/g) ?? []) expect(out).toContain(marker);
    expect(out.match(/\{\{/g)?.length).toBe(source.match(/\{\{/g)?.length);
  });
});
