// Regenerates examples/*.out.mjml and examples/*.html from examples/*.mjml with the built package
// (run `npm run build` first). test/examples.test.ts fails when these files are stale, so a visual
// change shows up in review as a diff of the rendered HTML.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import mjml2html from 'mjml';
import { assertNoErrors, createMjmlTailwind } from '../dist/index.mjs';

const dir = new URL('../examples/', import.meta.url);
const config = JSON.parse(readFileSync(new URL('mjml-tailwind.config.json', dir), 'utf8'));
const tw = await createMjmlTailwind(config);

for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjml') && !f.endsWith('.out.mjml'))) {
  const name = file.slice(0, -'.mjml'.length);
  const result = assertNoErrors(
    await tw.transform(readFileSync(new URL(file, dir), 'utf8'), { filename: file }),
  );
  const { html } = await mjml2html(result.mjml, { validationLevel: 'strict' });
  writeFileSync(new URL(`${name}.out.mjml`, dir), result.mjml);
  writeFileSync(new URL(`${name}.html`, dir), html);
  console.log(`examples/${name}: ${result.diagnostics.length} diagnostic(s)`);
}
