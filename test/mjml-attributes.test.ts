import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs script without types
import { render } from '../scripts/gen-attributes.mjs';

describe('generated MJML attribute table', () => {
  it('matches the installed mjml (run npm run gen:attributes after upgrading mjml)', () => {
    const onDisk = readFileSync(new URL('../src/generated/mjml-attributes.ts', import.meta.url), 'utf8');
    expect(onDisk).toBe((render as () => string)());
  });
});
