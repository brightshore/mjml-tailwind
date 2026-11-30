// Tailwind's output → email-safe declarations: lightningcss lowers nesting, media ranges and
// colors; custom properties are resolved here from :root/:host, @property initial values and the
// element's own classes; rem becomes px; calc, color-mix and lab() are folded to hex/rgba.

import { CSS_COLORS } from '../generated/css-colors.js';
import {
  type CssNode,
  classTokens,
  cssTrim,
  type Decl,
  indexOfTopLevel,
  parseCss,
  splitSpaces,
  splitTopLevel,
} from './css.js';
import type { LightningCssLike } from './types.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

/**
 * IE 11: lightningcss then flattens nesting, lowers media ranges and emits hex/rgba fallbacks for
 * every modern color. Safari 14 keeps the -webkit- twins Apple Mail needs (user-select,
 * appearance, mask-image, backdrop-filter) without prefixing what it already supports.
 */
const TARGETS = { ie: 11 << 16, safari: 14 << 16 };

export interface ClassRule {
  className: string;
  /** Full selector, still escaped, as Tailwind wrote it. */
  selector: string;
  /** Enclosing @media preludes, outermost first. */
  media: string[];
  /** Enclosing @supports preludes (from supports-* variants). */
  supports: string[];
  decls: Decl[];
  order: number;
}

export interface Stylesheet {
  rules: ClassRule[];
  /** Custom properties defined on :root/:host/* (the theme). */
  globals: Map<string, string>;
  /** Global custom properties declared !important: they beat an element's own values. */
  importantGlobals: Map<string, string>;
  /** @property initial values. */
  initials: Map<string, string>;
  /** Every class that produced at least one rule. */
  known: Set<string>;
  /** Known classes that produce nothing email can use, with the reason (`group` markers, @container...). */
  inert: Map<string, string>;
}

export function lightning(lc: LightningCssLike, css: string): string {
  const out = lc.transform({
    filename: 'mjml-tailwind.css',
    code: encodeUtf8(css),
    minify: false,
    targets: TARGETS,
    errorRecovery: true,
  });
  return decodeUtf8(out.code);
}

const UNIVERSAL = /^(\*|:where\(\s*\*\s*\)|:is\(\s*\*\s*\))$/;
const GLOBAL_SELECTOR =
  /^(:root|:host|\*|::?before|::?after|::backdrop|html|:where\(\s*\*\s*\)|:is\(\s*\*\s*\))$/;

/** Reads Tailwind's built CSS (already flattened by lightningcss) into per-class rules. */
export function readStylesheet(flatCss: string, candidates: Set<string>): Stylesheet {
  const sheet: Stylesheet = {
    rules: [],
    globals: new Map(),
    importantGlobals: new Map(),
    initials: new Map(),
    known: new Set(),
    inert: new Map(),
  };
  let order = 0;
  const walk = (nodes: CssNode[], media: string[], supports: string[]) => {
    for (const node of nodes) {
      if (node.type === 'at') {
        if (node.name === 'property') {
          const initial = node.decls.find((d) => d.prop === 'initial-value');
          const syntax = node.decls.find((d) => d.prop === 'syntax')?.value ?? '';
          // A bare 0 typed <length> must keep a unit inside calc(): `calc(2px + 0)` can't fold.
          const value = initial?.value.trim() === '0' && /<length/.test(syntax) ? '0px' : initial?.value;
          if (value !== undefined) sheet.initials.set(node.prelude.trim(), value);
          continue;
        }
        if (!node.children) continue;
        if (node.name === 'media') walk(node.children, [...media, legacyMedia(node.prelude)], supports);
        else if (node.name === 'supports') {
          // Tailwind's @property polyfill: covered by the @property initial values.
          if (/-webkit-hyphens|-moz-orient|margin-trim/.test(node.prelude)) continue;
          // Opacity modifiers: the color-mix() form keeps var(--color-*), so theme colors keep
          // their dark twin; it overrides the precomputed fallback Tailwind writes before it.
          if (TAILWIND_COLOR_MIX.test(node.prelude)) walk(node.children, media, supports);
          else walk(node.children, media, [...supports, node.prelude]);
        } else if (node.name === 'layer') walk(node.children, media, supports);
        else if (INERT_AT_RULES[node.name]) markInert(node.children, INERT_AT_RULES[node.name] as string);
        continue;
      }
      const parts = splitTopLevel(node.selector, ',').map(cssTrim);
      if (!media.length && parts.some((p) => GLOBAL_SELECTOR.test(p))) {
        // Only a universal selector applies to the element itself, so only its !important values
        // beat the element's own; :root and :host reach it by inheritance.
        const universal = parts.some((p) => UNIVERSAL.test(p));
        for (const d of node.decls) {
          if (!d.prop.startsWith('--')) continue;
          if (d.important && universal) sheet.importantGlobals.set(d.prop, d.value);
          else sheet.globals.set(d.prop, d.value);
        }
      }
      for (const selector of parts) {
        if (GLOBAL_SELECTOR.test(selector)) continue;
        const seen = new Set<string>();
        const all = classTokens(selector);
        const tokens = all.filter((t) => candidates.has(t.name));
        // `.group` in `.group-hover\:x:is(:where(.group):hover *)` is context, not the styled element,
        // whether or not the element it marks for is in this template.
        const styled = all.some((t) => !MARKER.test(t.name));
        for (const token of tokens) {
          if (seen.has(token.name)) continue;
          if (styled && MARKER.test(token.name)) {
            sheet.inert.set(token.name, MARKER_REASON);
            continue;
          }
          seen.add(token.name);
          sheet.known.add(token.name);
          sheet.rules.push({
            className: token.name,
            selector,
            media,
            supports,
            decls: node.decls,
            order: order++,
          });
        }
      }
      if (node.children.length) walk(node.children, media, supports);
    }
  };
  const markInert = (nodes: CssNode[], reason: string) => {
    for (const node of nodes) {
      if (node.type === 'at') {
        if (node.children) markInert(node.children, reason);
        continue;
      }
      for (const token of classTokens(node.selector))
        if (candidates.has(token.name)) sheet.inert.set(token.name, reason);
      markInert(node.children, reason);
    }
  };
  walk(parseCss(flatCss), [], []);
  for (const name of sheet.known) sheet.inert.delete(name);
  return sheet;
}

/**
 * Tailwind's `width < X` comes out of lightningcss as `not (min-width: X)`, which Media Queries
 * level 3 parsers (most email clients) reject. Written as a plain max-width just under X instead.
 */
export function legacyMedia(media: string): string {
  const not = /^not\s*\(\s*(min|max)-width\s*:\s*([\d.]+)(px|r?em)\s*\)$/i.exec(media.trim());
  if (!not) return media;
  const step = not[3] === 'px' ? 0.02 : 0.00125;
  const value = Number(not[2]) + (not[1]?.toLowerCase() === 'min' ? -step : step);
  return `(${not[1]?.toLowerCase() === 'min' ? 'max' : 'min'}-width: ${trimNumber(value)}${not[3]})`;
}

/** The feature query Tailwind wraps its color-mix() opacity form in; author queries keep theirs. */
const TAILWIND_COLOR_MIX = /^\(\s*color\s*:\s*color-mix\(\s*in\s+lab\s*,\s*red\s*,\s*red\s*\)\s*\)$/i;

/** Tailwind's marker classes (group, peer): context for group- and peer- variants, never styled. */
const MARKER = /^(group|peer)(\/.+)?$/;
const MARKER_REASON =
  "only marks an element for other classes' group- and peer- variants, which have no effect in email";
const INERT_AT_RULES: Record<string, string> = {
  container: 'is a container query, which email clients do not support',
  'starting-style': 'uses @starting-style (transitions), which email clients do not support',
};

const SIDE: Record<string, string> = {
  'inline-start': 'left',
  'inline-end': 'right',
  'block-start': 'top',
  'block-end': 'bottom',
};
const CORNER: Record<string, string> = {
  'start-start': 'top-left',
  'start-end': 'top-right',
  'end-start': 'bottom-left',
  'end-end': 'bottom-right',
};
const LOGICAL =
  /(^|[;{\s])((?:padding|margin|border|inset|scroll-padding|scroll-margin)-(?:inline|block)(?:-start|-end)?(?:-width|-style|-color)?|border-(?:start|end)-(?:start|end)-radius|text-align)\s*:\s*([^;{}]*?)\s*(!important)?\s*(?=[;}])/g;

/**
 * Logical properties → physical, for left-to-right text. Email clients don't know logical
 * properties, and lightningcss lowers them into :lang()/:dir() rules that can't be inlined.
 */
export function physicalProperties(css: string): string {
  // Strings and comments are masked so declaration-like text inside them is left alone.
  const kept: string[] = [];
  const masked = css.replace(
    /\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,
    (m) => `\uE001${kept.push(m) - 1}\uE001`,
  );
  const lowered = masked.replace(
    LOGICAL,
    (m, pre: string, prop: string, value: string, important?: string) => {
      const bang = important ? ' !important' : '';
      if (prop === 'text-align') {
        const v = value === 'start' ? 'left' : value === 'end' ? 'right' : value;
        return `${pre}text-align: ${v}${bang}`;
      }
      const corner = /^border-(start|end)-(start|end)-radius$/.exec(prop);
      if (corner) return `${pre}border-${CORNER[`${corner[1]}-${corner[2]}`]}-radius: ${value}${bang}`;
      const parts = /^(.*?)-(inline|block)(-start|-end)?(-width|-style|-color)?$/.exec(prop);
      if (!parts) return m;
      const [, box, axis, edge, suffix = ''] = parts as unknown as [string, string, string, string?, string?];
      const name = (side: string) => (box === 'inset' ? side : `${box}-${side}${suffix}`);
      if (edge) return `${pre}${name(SIDE[`${axis}${edge}`] as string)}: ${value}${bang}`;
      const [a, b] = axis === 'inline' ? ['left', 'right'] : ['top', 'bottom'];
      // `border-inline: 2px solid red` sets both edges to the whole value; only the width, style,
      // color and box properties take one value per edge.
      if (box === 'border' && !suffix)
        return `${pre}${name(a)}: ${value}${bang}; ${name(b)}: ${value}${bang}`;
      const [first = value, second = first] = splitSpaces(value);
      return `${pre}${name(a)}: ${first}${bang}; ${name(b)}: ${second}${bang}`;
    },
  );
  return lowered.replace(/\uE001(\d+)\uE001/g, (_m, n: string) => kept[Number(n)] as string);
}

export type VarLookup = (name: string) => string | undefined;

/** Substitutes var() references; unresolved ones with no fallback become empty. */
export function resolveVars(value: string, lookup: VarLookup, seen: Set<string> = new Set()): string {
  let out = '';
  let i = 0;
  for (;;) {
    const at = indexOfVar(value, i);
    if (at < 0) break;
    out += value.slice(i, at);
    const close = indexOfTopLevel(value, ')', at + 4);
    const inner = value.slice(at + 4, close < 0 ? value.length : close);
    const comma = indexOfTopLevel(inner, ',');
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    const found = seen.has(name) ? undefined : lookup(name);
    let replacement: string;
    if (found !== undefined && found.trim() !== 'initial') {
      replacement = resolveVars(found, lookup, new Set([...seen, name]));
      // An alias to a variable that doesn't exist is invalid, so this var()'s own fallback applies.
      if (replacement === '' && fallback !== undefined) replacement = resolveVars(fallback, lookup, seen);
    } else if (fallback !== undefined) {
      replacement = resolveVars(fallback, lookup, seen);
    } else replacement = '';
    out += replacement;
    i = close < 0 ? value.length : close + 1;
  }
  out += value.slice(i);
  // An empty var() in a list leaves stray separators behind: `, , x` → `x`. Quoted strings are
  // masked first so their text (`'a  b'`, `',,'`) comes through as written.
  const strings: string[] = [];
  const masked = out.replace(STRING, (m) => `\uE000${strings.push(m) - 1}\uE000`);
  return masked
    .replace(/(^|,)\s*(?=,|$)/g, '$1')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .replace(/,\s*,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\uE000(\d+)\uE000/g, (_m, n: string) => strings[Number(n)] as string);
}

const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;

/** Next `var(` at or after `from` that is not inside a string. */
function indexOfVar(value: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < value.length; i++) {
    const c = value[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (value.startsWith('var(', i) && !/[\w-]/.test(value[i - 1] ?? '')) return i;
  }
  return -1;
}

export function remToPx(value: string): string {
  // Only outside quoted strings: `content: 'a 1rem'` keeps its text.
  return outsideStrings(value, (part) =>
    part.replace(/(^|[\s(,+*/-])(-?\d*\.?\d+)rem\b/g, (_m, pre: string, n: string) => {
      return `${pre}${trimNumber(Number(n) * 16)}px`;
    }),
  );
}

const UNSAFE = /\b(?:lab|lch|oklab|oklch|color|color-mix|hwb|var)\(/i;

/**
 * Folds calc(), color-mix() and modern colors for many blocks of declarations at once, with one
 * lightningcss call. Keeps the email-safe (fallback) value of each property.
 */
export function finishDeclarations(lc: LightningCssLike, blocks: Decl[][]): Decl[][] {
  if (!blocks.length) return [];
  const css = blocks
    .map(
      (decls, i) =>
        `.k${i} {\n${decls.map((d) => `  ${d.prop}: ${remToPx(d.value)}${d.important ? ' !important' : ''};`).join('\n')}\n}`,
    )
    .join('\n');
  const parsed = parseCss(lightning(lc, css));
  const out: Decl[][] = blocks.map(() => []);
  for (const node of parsed) {
    if (node.type !== 'rule') continue;
    // lightningcss merges blocks with identical declarations into one rule: `.k0, .k4 { … }`.
    for (const selector of splitTopLevel(node.selector, ',')) {
      const m = /^\.k(\d+)$/.exec(selector.trim());
      const target = m ? out[Number(m[1])] : undefined;
      if (!target) continue;
      for (const d of node.decls) {
        if (UNSAFE.test(withoutStrings(d.value))) continue;
        // Email clients know the shorthand better than text-decoration-line.
        const prop = d.prop === 'text-decoration-line' ? 'text-decoration' : d.prop;
        const value = normalizeValue(prop, d.value);
        // A gradient whose stops all resolved to nothing (`bg-linear-to-r` alone) is invalid.
        if (/-gradient\(\s*\)/.test(value)) continue;
        target.push({ prop, value, important: d.important });
      }
    }
  }
  return out.map(dedupe);
}

/** The value with quoted strings emptied, so `content: "var(x"` isn't read as a function. */
function withoutStrings(value: string): string {
  return value.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
}

/** Last declaration of each property wins, keeping first-seen order of properties. */
function dedupe(decls: Decl[]): Decl[] {
  const map = new Map<string, Decl>();
  for (const d of decls) {
    const prev = map.get(d.prop);
    if (prev?.important && !d.important) continue;
    map.delete(d.prop);
    map.set(d.prop, d);
  }
  // lightningcss adds -ms- twins for its IE target; email output keeps the standard one. The
  // -webkit- twins Tailwind writes itself stay: Apple Mail needs them.
  for (const prop of [...map.keys()]) {
    const standard = prop.replace(/^-ms-/, '');
    if (standard !== prop && map.has(standard)) map.delete(prop);
  }
  return [...map.values()];
}

export function normalizeValue(prop: string, value: string): string {
  const v = outsideStrings(value.trim(), (part) => normalizeUnquoted(prop, part));
  return prop === 'font-family' ? quoteFontFamilies(v) : v;
}

/** Applies `fn` to the parts of a value outside quoted strings. */
function outsideStrings(value: string, fn: (part: string) => string): string {
  return value
    .split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/)
    .map((part, i) => (i % 2 ? part : fn(part)))
    .join('');
}

function normalizeUnquoted(prop: string, value: string): string {
  let v = value;
  // Tailwind's rounded-full and the like are calc(infinity * 1px).
  v = v.replace(/(-?\d*\.?\d+)e\+?(\d+)px/gi, (m, _n, e: string) => (Number(e) >= 5 ? '9999px' : m));
  v = v.replace(/\b(\d{6,})(\.\d+)?px\b/g, '9999px');
  v = v.replace(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+%?)\s*)?\)/gi,
    (_m, r, g, b, a) => color(Number(r), Number(g), Number(b), a === undefined ? 1 : parseAlpha(a)),
  );
  v = v.replace(/#([0-9a-f]{3,8})\b/gi, (_m, hex: string) => normalizeHex(hex));
  v = v.replace(/(^|[\s(,/-])\.(\d)/g, '$10.$2');
  if (COLOR_PROPS.test(prop)) v = keywordsToHex(v);
  // Gradient color interpolation (`to right in oklab`) is unknown to most email clients.
  v = v.replace(INTERPOLATION_ALONE, '$1').replace(INTERPOLATION, '');
  v = v.replace(/\bcurrentcolor\b/gi, 'currentcolor');
  // Outlook ignores rgba(); a fully transparent color is safer as the keyword.
  if (COLOR_PROPS.test(prop) && /^rgba\(0, 0, 0, 0\)$/.test(v.trim())) v = 'transparent';
  // lightningcss drops default filter arguments (`invert(100%)` → `invert()`); older engines want them.
  if (/filter/.test(prop))
    v = v.replace(/\b([a-z-]+)\(\)/g, (m, fn: string) =>
      FILTER_DEFAULTS[fn] ? `${fn}(${FILTER_DEFAULTS[fn]})` : m,
    );
  return v;
}

const FILTER_DEFAULTS: Record<string, string> = {
  invert: '100%',
  grayscale: '100%',
  sepia: '100%',
  brightness: '100%',
  contrast: '100%',
  saturate: '100%',
  opacity: '100%',
  blur: '0',
  'hue-rotate': '0deg',
};

const COLOR_PROPS = /color|background|border|outline|shadow|decoration|fill|stroke|column-rule|^mso-/;
const INTERP_SPACE =
  '(?:srgb(?:-linear)?|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz(?:-d50|-d65)?|oklab|oklch|lab|lch|hsl|hwb)(?:\\s+(?:shorter|longer|increasing|decreasing)\\s+hue)?';
const INTERPOLATION_ALONE = new RegExp(`(-gradient\\()\\s*in\\s+${INTERP_SPACE}\\s*,\\s*`, 'gi');
const INTERPOLATION = new RegExp(`\\s+in\\s+${INTERP_SPACE}(?=\\s*,)`, 'gi');

/** lightningcss writes the shortest color (`#ff0000` → `red`); email output uses six-digit hex. */
function keywordsToHex(value: string): string {
  return value.replace(/(^|[\s,(])([a-z]+)(?=$|[\s,)])/gi, (m, pre: string, word: string) => {
    const hex = CSS_COLORS[word.toLowerCase()];
    return hex ? `${pre}${hex}` : m;
  });
}

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

/** lightningcss drops the quotes around multi-word family names; email clients want them back. */
function quoteFontFamilies(value: string): string {
  return splitTopLevel(value, ',')
    .map((f) => {
      const name = f.trim();
      if (!/\s/.test(name) || /^["']/.test(name) || GENERIC_FAMILIES.has(name.toLowerCase())) return name;
      return `'${name}'`;
    })
    .join(', ');
}

function parseAlpha(a: string): number {
  return a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a);
}

function color(r: number, g: number, b: number, a: number): string {
  const c = [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))));
  if (a >= 1) return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  return `rgba(${c.join(', ')}, ${trimNumber(Math.round(a * 1000) / 1000)})`;
}

function normalizeHex(hex: string): string {
  const h = hex.toLowerCase();
  const expand = (s: string) => [...s].map((x) => x + x).join('');
  if (h.length === 3) return `#${expand(h)}`;
  if (h.length === 6) return `#${h}`;
  const full = h.length === 4 ? expand(h) : h;
  if (full.length !== 8) return `#${h}`;
  const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
  return color(n(0), n(2), n(4), n(6) / 255);
}

export function trimNumber(n: number): string {
  return String(Math.round(n * 10000) / 10000);
}
