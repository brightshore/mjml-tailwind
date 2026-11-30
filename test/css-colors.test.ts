import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs script without types
import { render } from '../scripts/gen-colors.mjs';

describe('generated CSS colour table', () => {
  it('matches the color-name package (run npm run gen:colors to refresh)', () => {
    const onDisk = readFileSync(new URL('../src/generated/css-colors.ts', import.meta.url), 'utf8');
    expect(onDisk).toBe((render as () => string)());
  });
});
