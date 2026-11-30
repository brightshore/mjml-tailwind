// The differential test's own comparison rules: each case is one way it could call different
// CSS the same, or the same CSS different.

import { describe, expect, it } from 'vitest';
import type { Decl } from '../../src/core/css.js';
import { longhands, namedColorsToHex, physical } from './allowlist.js';
import {
  canonicalValue,
  classify,
  emptyGroups,
  type Groups,
  key,
  mediaPart,
  orderConflicts,
  selector,
} from './compare.js';
import { rulesFor } from './oracle.js';

const d = (prop: string, value: string): Decl => ({ prop, value, important: false });
const groups = (entries: [string, Decl[]][], ordered = entries.map(([k]) => k)): Groups => ({
  decls: new Map(entries),
  ordered,
});

describe('comparison harness', () => {
  it('keeps whitespace inside strings while normalizing it elsewhere', () => {
    expect(canonicalValue('rgb( 1 ,2 )  "a  b"')).toBe('rgb(1,2) "a  b"');
    expect(canonicalValue('"a  b"')).not.toBe(canonicalValue('"a b"'));
  });

  it('keeps the order of competing declarations, not of independent ones', () => {
    expect(key([d('color', 'red'), d('color', 'blue')])).not.toBe(
      key([d('color', 'blue'), d('color', 'red')]),
    );
    expect(key([d('color', 'red'), d('margin', '0')])).toBe(key([d('margin', '0'), d('color', 'red')]));
  });

  it('reads only the positive dark feature as dark', () => {
    expect(mediaPart('(prefers-color-scheme: dark)', 'ours')).toBe('dark');
    expect(mediaPart('not (prefers-color-scheme: dark)', 'ours')).not.toBe('dark');
  });

  it("replaces only the tested element's classes in selectors", () => {
    const tested = new Set(['x']);
    expect(selector('.foo:hover .x', tested)).toBe('.foo:hover &');
    expect(selector('.foo:hover .x', tested)).not.toBe(selector('.bar:hover .x', tested));
  });

  it('flags groups that set one property in a different order', () => {
    const red = [d('color', 'red')];
    const blue = [d('color', 'blue')];
    const ours = groups([
      ['min:768 &', red],
      ['min:1024 &', blue],
    ]);
    const theirs = groups([
      ['min:1024 &', blue],
      ['min:768 &', red],
    ]);
    expect(orderConflicts(ours, theirs)).toEqual(['min:768 & before min:1024 &']);
    expect(classify('x', 'variant', ours, theirs).verdict).toBe('unexpected');
    expect(classify('x', 'variant', ours, ours).verdict).toBe('agree');
    expect(orderConflicts(emptyGroups(), emptyGroups())).toEqual([]);
  });

  it('gives both edges the whole border-inline shorthand', () => {
    expect(physical(d('border-inline', '1px solid #123456')).map((x) => `${x.prop}:${x.value}`)).toEqual([
      'border-left:1px solid #123456',
      'border-right:1px solid #123456',
    ]);
  });

  it('resets the parts a border shorthand leaves out', () => {
    expect(longhands(d('border-top', '1px solid')).map((x) => `${x.prop}:${x.value}`)).toEqual([
      'border-top-width:1px',
      'border-top-style:solid',
      'border-top-color:currentcolor',
    ]);
  });

  it('rewrites color names only outside strings and url()', () => {
    expect(namedColorsToHex('red "red" url(red.png)')).toBe('#ff0000 "red" url(red.png)');
  });

  it("keeps only the selector-list branches that target the element's class", () => {
    const rule = { selector: '.a:hover,.b:focus', atRules: [], decls: [d('color', 'red')] };
    expect(rulesFor([rule], ['a']).map((r) => r.selector)).toEqual(['.a:hover']);
    expect(rulesFor([rule], ['c'])).toEqual([]);
  });
});

describe('selector spelling', () => {
  it('compares other classes in one spelling, whichever compiler escaped them', () => {
    const tested = new Set(['group']);
    expect(selector(':is(:where(.group):hover .md\\:group-hover\\:underline)', tested)).toBe(
      selector(':is(:where(.group):hover .md_group-hover_underline)', tested),
    );
  });
});
