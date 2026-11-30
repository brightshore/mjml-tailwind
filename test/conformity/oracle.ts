// React Email as an oracle: one render of its <Tailwind> component over every class list, read
// back from the HTML the way an email client would get it: the inline `style` of each element, and
// the rules of the head <style> that belong to the classes it left on the element.

import { createElement } from 'react';
import { Body, Head, Html, render, Tailwind } from 'react-email';
import { type CssNode, type Decl, indexOfTopLevel, parseCss, splitTopLevel } from '../../src/core/css.js';

export interface OracleRule {
  /** React Email's selector (class names sanitized by React Email). */
  selector: string;
  /** Enclosing at-rules, outermost first, as `@media (min-width:40rem)`. */
  atRules: string[];
  decls: Decl[];
}

export interface OracleResult {
  /** The element's inline style. */
  base: Decl[];
  /** The head rules that target a class React Email left on the element. */
  rules: OracleRule[];
  /** The element's class attribute after React Email's rewrite. */
  className: string;
}

/** Renders every class list on its own `<div>` inside one `<Tailwind>`, and reads each back. */
export async function reactEmail(classLists: readonly string[]): Promise<OracleResult[]> {
  const divs = classLists.map((className, i) =>
    createElement('div', { key: i, 'data-i': String(i), className }),
  );
  const html = await render(
    createElement(
      Tailwind,
      null,
      createElement(Html, null, createElement(Head), createElement(Body, null, ...divs)),
    ),
  );
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  // A <style> body is raw text: entities in it reach CSS as written, so it isn't decoded.
  const rules = flattenRules(parseCss(css));

  const results: OracleResult[] = classLists.map(() => ({ base: [], rules: [], className: '' }));
  for (const m of html.matchAll(/<div\s([^>]*?)\/?>/g)) {
    const attrs = attributes(m[1] as string);
    const index = attrs.get('data-i');
    if (index === undefined) continue;
    const result = results[Number(index)];
    if (!result) continue;
    result.className = attrs.get('class') ?? '';
    result.base = parseStyle(attrs.get('style') ?? '');
    const names = result.className.split(/\s+/).filter(Boolean);
    result.rules = rulesFor(rules, names);
  }
  return results;
}

/**
 * The rules that target one of `names`, keeping only the selector-list branches that do:
 * `.a:hover,.b:focus` counts as `.a:hover` for an element with class `a`.
 */
export function rulesFor(rules: OracleRule[], names: string[]): OracleRule[] {
  const out: OracleRule[] = [];
  for (const r of rules) {
    const branches = splitTopLevel(r.selector, ',').filter((b) => names.some((n) => selectorHasClass(b, n)));
    if (branches.length) out.push({ ...r, selector: branches.map((b) => b.trim()).join(',') });
  }
  return out;
}

function flattenRules(nodes: CssNode[], atRules: string[] = []): OracleRule[] {
  const out: OracleRule[] = [];
  for (const node of nodes) {
    if (node.type === 'at') {
      if (node.children)
        out.push(...flattenRules(node.children, [...atRules, `@${node.name} ${node.prelude}`]));
      continue;
    }
    if (node.decls.length) out.push({ selector: node.selector, atRules, decls: node.decls });
    if (node.children.length) out.push(...flattenRules(node.children, atRules));
  }
  return out;
}

function selectorHasClass(selector: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\.${escaped}(?![\\w-])`).test(selector);
}

function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of text.matchAll(/([\w:-]+)="([^"]*)"/g))
    out.set(a[1] as string, decodeEntities(a[2] as string));
  return out;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** `color:red;font-size:1rem!important` → declarations. */
export function parseStyle(style: string): Decl[] {
  const out: Decl[] = [];
  for (const part of splitTopLevel(style, ';')) {
    const text = part.trim();
    if (!text) continue;
    const colon = indexOfTopLevel(text, ':');
    if (colon <= 0) continue;
    let value = text.slice(colon + 1).trim();
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/\s*!\s*important$/i, '');
    out.push({ prop: text.slice(0, colon).trim().toLowerCase(), value, important });
  }
  return out;
}
