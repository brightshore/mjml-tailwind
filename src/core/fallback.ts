// Head <mj-style> rules for what attributes can't express. MJML puts `css-class` on a component's
// outer cell, so each rule aims at the element that actually shows the style (spike C showed rules
// on the outer cell lose to MJML's own inline styles).

import { classTokens, type Decl, serializeDecls, splitTopLevel } from './css.js';
import { MOBILE_BREAKPOINT } from './theme.js';

/** Selector, relative to the css-class, of the element a component's styles belong on. */
export function innerSelector(tag: string, hasHref: boolean): string {
  switch (tag) {
    case 'mj-text':
    case 'mj-spacer':
      return ' > div';
    case 'mj-button':
      return hasHref ? ' a' : ' p';
    case 'mj-image':
      return ' img';
    case 'mj-table':
    case 'mj-divider':
      return ' > table';
    default:
      return '';
  }
}

export interface HeadRule {
  selector: string;
  media: string[];
  /** @supports conditions (from supports-* variants), outermost first. */
  supports?: string[];
  decls: Decl[];
}

/** Rewrites a Tailwind selector for `className` to aim at `target` (`.mjtw-3 > div`). */
export function retarget(selector: string, className: string, target: string): string {
  let out = '';
  let last = 0;
  for (const token of classTokens(selector)) {
    if (token.name !== className) continue;
    out += selector.slice(last, token.start) + target;
    last = token.end;
  }
  return out + selector.slice(last);
}

export function mobileMedia(): string {
  return `only screen and (max-width:${MOBILE_BREAKPOINT - 1}px)`;
}

export const DARK_MEDIA = '(prefers-color-scheme: dark)';

/**
 * Joins stacked media queries with `and`, keeping a media type (`only screen`) at the front. A
 * query list distributes: `A, B` inside `C` is `A and C, B and C`, so the intersection holds.
 */
export function joinMedia(media: string[]): string {
  let combos: string[][] = [[]];
  for (const m of media) {
    const options = splitTopLevel(m, ',')
      .map((q) => q.trim())
      .filter(Boolean);
    combos = combos.flatMap((combo) => options.map((q) => [...combo, q]));
  }
  return combos.map(joinQuery).join(', ');
}

function joinQuery(queries: string[]): string {
  let typed = false;
  const conditions = queries.map((m) => {
    const t = /^only\s+screen\s+and\s+/i.exec(m);
    if (t) typed = true;
    return t ? m.slice(t[0].length) : m;
  });
  return `${typed ? 'only screen and ' : ''}${conditions.join(' and ')}`;
}

/** Head CSS for a list of rules, in order. */
export function renderRules(rules: HeadRule[], important: boolean): string {
  // Only adjacent rules with the same conditions share a wrapper: regrouping rules further apart
  // would reorder them and change which one wins where both conditions match.
  const groups: { key: string; media: string; supports: string[]; rules: HeadRule[] }[] = [];
  for (const r of rules) {
    const media = joinMedia(r.media);
    const supports = r.supports ?? [];
    const key = JSON.stringify([supports, media]);
    const last = groups.at(-1);
    if (last?.key === key) last.rules.push(r);
    else groups.push({ key, media, supports, rules: [r] });
  }
  const out: string[] = [];
  for (const { media, supports, rules: list } of groups) {
    let lines = list.map((r) => `${r.selector} { ${serializeDecls(r.decls, important)} }`);
    const wrappers = [...supports.map((c) => `@supports ${c}`), ...(media ? [`@media ${media}`] : [])];
    for (const at of wrappers.reverse()) lines = [`${at} {`, ...lines.map((l) => `  ${l}`), '}'];
    out.push(...lines);
  }
  return out.join('\n');
}
