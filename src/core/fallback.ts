// Head <mj-style> rules for what attributes can't express. MJML puts `css-class` on a component's
// outer cell, so each rule aims at the element that actually shows the style (spike C showed rules
// on the outer cell lose to MJML's own inline styles).

import { classTokens, type Decl, serializeDecls } from './css.js';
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

/** Joins stacked media queries with `and`, keeping a media type (`only screen`) at the front. */
export function joinMedia(media: string[]): string {
  let typed = false;
  const conditions = media.map((m) => {
    const t = /^only\s+screen\s+and\s+/i.exec(m);
    if (t) typed = true;
    return t ? m.slice(t[0].length) : m;
  });
  return `${typed ? 'only screen and ' : ''}${conditions.join(' and ')}`;
}

/** Head CSS for a list of rules, grouped by media in first-seen order. */
export function renderRules(rules: HeadRule[], important: boolean): string {
  const groups = new Map<string, HeadRule[]>();
  for (const r of rules) {
    const key = joinMedia(r.media);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  const out: string[] = [];
  for (const [media, list] of groups) {
    const body = list.map((r) => `${r.selector} { ${serializeDecls(r.decls, important)} }`);
    if (!media) out.push(...body);
    else out.push(`@media ${media} {\n${body.map((b) => `  ${b}`).join('\n')}\n}`);
  }
  return out.join('\n');
}
