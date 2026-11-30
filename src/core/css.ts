// A small CSS reader for the flat stylesheets lightningcss gives back: rules, at-rules and
// declarations, with strings and comments respected. Not a general-purpose parser.

/** Trims CSS whitespace only (space, tab, newline, carriage return, form feed), not U+00A0. */
export function cssTrim(text: string): string {
  return text.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '');
}

export interface Decl {
  prop: string;
  value: string;
  important: boolean;
}

export interface Rule {
  type: 'rule';
  selector: string;
  decls: Decl[];
  children: CssNode[];
}

export interface AtRule {
  type: 'at';
  name: string;
  prelude: string;
  decls: Decl[];
  /** null for a statement at-rule such as `@layer a, b;`. */
  children: CssNode[] | null;
}

export type CssNode = Rule | AtRule;

export function parseCss(css: string): CssNode[] {
  const reader = { css, i: 0 };
  const { nodes } = parseBlock(reader, false);
  return nodes;
}

function parseBlock(r: { css: string; i: number }, nested: boolean): { nodes: CssNode[]; decls: Decl[] } {
  const nodes: CssNode[] = [];
  const decls: Decl[] = [];
  const { css } = r;
  while (r.i < css.length) {
    skipSpaceAndComments(r);
    if (r.i >= css.length) break;
    if (css[r.i] === '}') {
      if (nested) r.i++;
      if (nested) return { nodes, decls };
      r.i++;
      continue;
    }
    const start = r.i;
    const stop = scanUntil(r, ';{}');
    const text = cssTrim(css.slice(start, r.i));
    if (stop === '{') {
      r.i++;
      const inner = parseBlock(r, true);
      if (text.startsWith('@')) {
        const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(text);
        nodes.push({
          type: 'at',
          name: (m?.[1] ?? '').toLowerCase(),
          prelude: (m?.[2] ?? '').trim(),
          decls: inner.decls,
          children: inner.nodes,
        });
      } else {
        nodes.push({ type: 'rule', selector: text, decls: inner.decls, children: inner.nodes });
      }
    } else {
      if (stop === ';') r.i++;
      if (!text) continue;
      if (text.startsWith('@')) {
        const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(text);
        nodes.push({
          type: 'at',
          name: (m?.[1] ?? '').toLowerCase(),
          prelude: (m?.[2] ?? '').trim(),
          decls: [],
          children: null,
        });
        continue;
      }
      const colon = indexOfTopLevel(text, ':');
      if (colon <= 0) continue;
      let value = text.slice(colon + 1).trim();
      let important = false;
      const bang = /\s*!\s*important\s*$/i.exec(value);
      if (bang) {
        important = true;
        value = value.slice(0, bang.index).trim();
      }
      decls.push({ prop: text.slice(0, colon).trim(), value, important });
    }
  }
  return { nodes, decls };
}

function skipSpaceAndComments(r: { css: string; i: number }): void {
  const { css } = r;
  for (;;) {
    while (r.i < css.length && /\s/.test(css[r.i] as string)) r.i++;
    if (css.startsWith('/*', r.i)) {
      const end = css.indexOf('*/', r.i + 2);
      r.i = end < 0 ? css.length : end + 2;
      continue;
    }
    return;
  }
}

/** Advances to the first of `stops` at paren depth 0 outside strings; returns it (or '' at the end). */
function scanUntil(r: { css: string; i: number }, stops: string): string {
  const { css } = r;
  let depth = 0;
  while (r.i < css.length) {
    const ch = css[r.i] as string;
    if (ch === '"' || ch === "'") {
      r.i = skipString(css, r.i);
      continue;
    }
    if (ch === '\\') {
      r.i += 2;
      continue;
    }
    if (css.startsWith('/*', r.i)) {
      const end = css.indexOf('*/', r.i + 2);
      r.i = end < 0 ? css.length : end + 2;
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth <= 0 && stops.includes(ch)) return ch;
    r.i++;
  }
  return '';
}

function skipString(text: string, i: number): number {
  const quote = text[i];
  i++;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\\') i++;
    i++;
  }
  return i + 1;
}

/** Index of `ch` at paren depth 0 outside strings, or -1. */
export function indexOfTopLevel(text: string, ch: string, from = 0): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i = skipString(text, i) - 1;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (depth === 0 && c === ch) return i;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
  }
  return -1;
}

/** Splits on `sep` at paren depth 0 outside strings. */
export function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (;;) {
    const at = indexOfTopLevel(text, sep, start);
    if (at < 0) break;
    parts.push(text.slice(start, at));
    start = at + 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Splits a value on top-level whitespace: `1px solid rgb(0, 0, 0)` → 3 parts. */
export function splitSpaces(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i] as string;
    if (c === '"' || c === "'") {
      const end = skipString(value, i);
      current += value.slice(i, end);
      i = end - 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (depth === 0 && /\s/.test(c)) {
      if (current) parts.push(current);
      current = '';
    } else current += c;
  }
  if (current) parts.push(current);
  return parts;
}

export interface ClassToken {
  start: number;
  end: number;
  name: string;
}

/** Class selectors in a selector, with their spans and unescaped names. */
export function classTokens(selector: string): ClassToken[] {
  const out: ClassToken[] = [];
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '"' || c === "'") {
      i = skipString(selector, i) - 1;
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '[') {
      const close = indexOfTopLevel(selector, ']', i + 1);
      if (close > i) i = close;
      continue;
    }
    if (c !== '.') continue;
    let j = i + 1;
    let name = '';
    while (j < selector.length) {
      const ch = selector[j] as string;
      if (ch === '\\') {
        const hex = /^[0-9a-fA-F]{1,6}[ \t\n\r\f]?/.exec(selector.slice(j + 1, j + 8));
        if (hex) {
          name += String.fromCodePoint(Number.parseInt(cssTrim(hex[0]), 16));
          j += 1 + hex[0].length;
        } else {
          name += selector[j + 1] ?? '';
          j += 2;
        }
        continue;
      }
      if (/[\w-]/.test(ch) || ch.charCodeAt(0) > 127) {
        name += ch;
        j++;
        continue;
      }
      break;
    }
    if (name) out.push({ start: i, end: j, name });
    i = j - 1;
  }
  return out;
}

export function serializeDecls(decls: Decl[], forceImportant = false): string {
  return decls
    .map((d) => `${d.prop}: ${d.value}${d.important || forceImportant ? ' !important' : ''};`)
    .join(' ');
}
