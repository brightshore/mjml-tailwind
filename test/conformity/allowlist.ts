// What the differential test accepts as a deliberate difference from React Email: normalization
// rules (our documented conventions, and forms that mean the same CSS) and per-class exceptions.
// A rule rewrites declarations toward one canonical form; an entry is "deliberate" when it only
// matches once rules are applied, and the report names the rules it needed.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as lightningcss from 'lightningcss';
import type { Decl } from '../../src/core/css.js';
import { splitTopLevel } from '../../src/core/css.js';

export type Context = 'base' | 'variant';

export interface NormalizationRule {
  id: string;
  description: string;
  reason: string;
  /** Contexts the rule applies to (default: both). */
  contexts?: Context[];
  /** Rewrites React Email's declarations. */
  theirs?: (decls: Decl[]) => Decl[];
  /** Rewrites ours. */
  ours?: (decls: Decl[]) => Decl[];
}

export interface ClassException {
  /** The entry's class list, exactly as in classes.ts. */
  classes: string;
  context: Context;
  reason: string;
  /**
   * The difference this exception accepts, after every normalization rule: the `prop:value`
   * entries only we write, and those only React Email writes (variant rows prefix them with their
   * condition and selector). Any other difference is still unexpected.
   */
  ours: string[];
  theirs: string[];
}

const mapValues = (fn: (value: string, prop: string) => string) => (decls: Decl[]) =>
  decls.map((d) => ({ ...d, value: fn(d.value, d.prop) }));

const trim = (n: number, places = 4) => String(Math.round(n * 10 ** places) / 10 ** places);
const hex2 = (n: number) => n.toString(16).padStart(2, '0');
const toHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** The CSS names lightningcss writes instead of a hex, when the name is shorter. */
const NAMED_COLORS: Record<string, string> = {
  red: '#ff0000',
  tan: '#d2b48c',
  navy: '#000080',
  gold: '#ffd700',
  gray: '#808080',
  grey: '#808080',
  green: '#008000',
  lime: '#00ff00',
  peru: '#cd853f',
  pink: '#ffc0cb',
  plum: '#dda0dd',
  snow: '#fffafa',
  teal: '#008080',
  azure: '#f0ffff',
  beige: '#f5f5dc',
  brown: '#a52a2a',
  coral: '#ff7f50',
  ivory: '#fffff0',
  khaki: '#f0e68c',
  linen: '#faf0e6',
  olive: '#808000',
  wheat: '#f5deb3',
  indigo: '#4b0082',
  maroon: '#800000',
  orange: '#ffa500',
  orchid: '#da70d6',
  purple: '#800080',
  salmon: '#fa8072',
  sienna: '#a0522d',
  silver: '#c0c0c0',
  tomato: '#ff6347',
  violet: '#ee82ee',
};

// ---------------------------------------------------------------------------------------------
// sRGB gamut mapping: the same oklch() color converted the way React Email does it (per-channel
// clipping) and the way lightningcss does it (CSS Color 4 gamut mapping).

/** React Email's oklch → rgb (its sanitize-declarations.ts, MIT): convert, clamp, toFixed(0). */
function clippedOklch(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h / 180) * Math.PI);
  const b = c * Math.sin((h / 180) * Math.PI);
  const lms = [
    (l + 0.3963377773761749 * a + 0.2158037573099136 * b) ** 3,
    (l - 0.1055613458156586 * a - 0.0638541728258133 * b) ** 3,
    (l - 0.0894841775298119 * a - 1.2914855480194092 * b) ** 3,
  ] as const;
  const matrix = [
    [4.076741636075958, -3.307711539258063, 0.2309699031821043],
    [-1.2684379732850315, 2.609757349287688, -0.341319376002657],
    [-0.0041960761386756, -0.7034186179359362, 1.7076146940746117],
  ];
  const gamma = (x: number) => {
    const abs = Math.abs(x);
    return abs > 0.0031308 ? Math.sign(x || 1) * (abs ** (1 / 2.4) * 1.055 - 0.055) : x * 12.92;
  };
  return matrix.map((row) => {
    const linear = (row[0] as number) * lms[0] + (row[1] as number) * lms[1] + (row[2] as number) * lms[2];
    return Number(Math.min(Math.max(255 * gamma(linear), 0), 255).toFixed(0));
  }) as [number, number, number];
}

const require = createRequire(import.meta.url);

/** `r,g,b` as React Email writes a Tailwind theme color → the hex lightningcss writes for it. */
const GAMUT: Map<string, string> = (() => {
  const theme = readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8');
  const colors = [...theme.matchAll(/--color-[\w-]+:\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)\)/g)];
  const css = colors.map((m, i) => `.c${i} { color: oklch(${m[1]}% ${m[2]} ${m[3]}); }`).join('\n');
  const out = lightningcss
    .transform({ filename: 'gamut.css', code: Buffer.from(css), targets: { ie: 11 << 16 } })
    .code.toString();
  const converted = new Map<number, string>();
  for (const m of out.matchAll(/\.c(\d+)\s*\{\s*color:\s*([^;}]+)/g))
    converted.set(Number(m[1]), m[2]?.trim() ?? '');
  const map = new Map<string, string>();
  colors.forEach((m, i) => {
    const hue = m[3] === 'none' ? 0 : Number(m[3]);
    const rgb = clippedOklch(Number(m[1]) / 100, Number(m[2]), hue);
    const ours = canonicalHex(converted.get(i) ?? '');
    if (ours && ours !== toHex(...rgb)) map.set(rgb.join(','), ours);
  });
  return map;
})();

/** Color names → hex, outside quoted strings and url(): `content: "red"` is text, not a color. */
export function namedColorsToHex(value: string): string {
  return value
    .split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|url\([^)]*\))/)
    .map((part, i) =>
      i % 2 ? part : part.replace(/\b([a-z]+)\b/g, (m, name: string) => NAMED_COLORS[name] ?? m),
    )
    .join('');
}

function canonicalHex(value: string): string | undefined {
  const named = NAMED_COLORS[value.toLowerCase()];
  if (named) return named;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (!m) return undefined;
  const h = (m[1] as string).toLowerCase();
  return h.length === 3 ? `#${[...h].map((x) => x + x).join('')}` : `#${h}`;
}

// ---------------------------------------------------------------------------------------------
// The font-sans stack in the theme React Email bundles, and in the installed tailwindcss.

function fontSans(css: string): string {
  const m = /--font-sans:\s*([^;]+);/.exec(css);
  return canonicalFamilies(m?.[1] ?? '');
}

function canonicalFamilies(value: string): string {
  return splitTopLevel(value, ',')
    .map((f) => f.trim().replace(/^"(.*)"$/, "'$1'"))
    .join(',');
}

const FONT_SANS = {
  reactEmail: fontSans(
    readFileSync(
      fileURLToPath(
        new URL(
          '../../node_modules/react-email/dist/components/tailwind/utils/tailwindcss/tailwind-stylesheets/theme.mjs',
          import.meta.url,
        ),
      ),
      'utf8',
    ),
  ),
  tailwind: fontSans(readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8')),
};

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((x) => Math.round(x * 255)) as [number, number, number];
}

/** Folds a calc() whose terms all share one unit: `calc(50px + 48px)` → `98px`. */
function foldCalc(value: string): string {
  // Innermost first, until nothing more folds: `calc(16px*calc(1 - 0))` → `16px`.
  let current = value;
  for (;;) {
    const next = foldInnermost(current);
    if (next === current) return current;
    current = next;
  }
}

function foldInnermost(value: string): string {
  return value.replace(/calc\(([^()]*)\)/g, (whole, inner: string) => {
    const terms = [...inner.matchAll(/(-?\d*\.?\d+)([a-z%]*)/gi)];
    // Unitless terms are factors (`16px*0`); the rest must share one unit.
    const units = new Set(terms.map((t) => t[2]).filter(Boolean));
    if (units.size > 1 || !/^[-+*/\d.\sa-z%]+$/i.test(inner)) return whole;
    const unit = ([...units][0] as string | undefined) ?? '';
    const result = evaluate(inner.replace(/[a-z%]+/gi, ''));
    return result === undefined ? whole : `${trim(result)}${unit}`;
  });
}

/** `a op b op c…` with + - * / and the usual precedence; undefined when it isn't that. */
function evaluate(expression: string): number | undefined {
  const tokens = expression.match(/-?\d*\.?\d+|[-+*/]/g);
  if (!tokens || tokens.join('') !== expression.replace(/\s+/g, '')) return undefined;
  const sums: number[] = [];
  let sign = 1;
  let term: number | undefined;
  let op: string | undefined;
  for (const token of tokens) {
    if (/^[-+]$/.test(token) && term !== undefined && op === undefined) {
      sums.push(sign * term);
      sign = token === '-' ? -1 : 1;
      term = undefined;
    } else if (token === '*' || token === '/') op = token;
    else {
      const n = Number(token);
      if (Number.isNaN(n)) return undefined;
      if (term !== undefined && op === undefined) {
        // `50-48`: a signed number straight after a term.
        sums.push(sign * term);
        sign = 1;
        term = n;
        continue;
      }
      term = term === undefined ? n : op === '*' ? term * n : term / n;
      op = undefined;
    }
  }
  if (term === undefined || op !== undefined) return undefined;
  sums.push(sign * term);
  const total = sums.reduce((a, b) => a + b, 0);
  return Number.isFinite(total) ? total : undefined;
}

// ---------------------------------------------------------------------------------------------
// Shorthands and logical properties, expanded to physical longhands in cascade order.

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const;
const BORDER_STYLES = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/;

function spaces(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const c of value) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && /\s/.test(c)) {
      if (current) out.push(current);
      current = '';
    } else current += c;
  }
  if (current) out.push(current);
  return out;
}

function fourSides(value: string): string[] {
  const [t = '0', r = t, b = t, l = r] = spaces(value);
  return [t, r, b, l];
}

const LOGICAL_SIDE: Record<string, string> = {
  'inline-start': 'left',
  'inline-end': 'right',
  'block-start': 'top',
  'block-end': 'bottom',
};
const LOGICAL_CORNER: Record<string, string> = {
  'start-start': 'top-left',
  'start-end': 'top-right',
  'end-start': 'bottom-left',
  'end-end': 'bottom-right',
};

/** Logical property → physical ones (left-to-right): `padding-inline` → left and right. */
export function physical(d: Decl): Decl[] {
  const corner = /^border-(start|end)-(start|end)-radius$/.exec(d.prop);
  if (corner) return [{ ...d, prop: `border-${LOGICAL_CORNER[`${corner[1]}-${corner[2]}`]}-radius` }];
  const m =
    /^(padding|margin|border|inset|scroll-padding|scroll-margin)-(inline|block)(-start|-end)?(-width|-style|-color)?$/.exec(
      d.prop,
    );
  if (!m) return [d];
  const [, box, axis, edge, part = ''] = m as unknown as [string, string, string, string?, string?];
  const name = (side: string) => (box === 'inset' ? side : `${box}-${side}${part}`);
  if (edge) return [{ ...d, prop: name(LOGICAL_SIDE[`${axis}${edge}`] as string) }];
  const [a, b] = axis === 'inline' ? ['left', 'right'] : ['top', 'bottom'];
  // `border-inline: 1px solid red` is the whole border on both edges, not one value per edge.
  if (box === 'border' && !part)
    return [
      { ...d, prop: name(a as string) },
      { ...d, prop: name(b as string) },
    ];
  const [first = d.value, second = first] = spaces(d.value);
  return [
    { ...d, prop: name(a as string), value: first },
    { ...d, prop: name(b as string), value: second },
  ];
}

/** A shorthand → the longhands it sets. Unknown properties pass through. */
export function longhands(d: Decl): Decl[] {
  const at = (prop: string, value: string): Decl => ({ ...d, prop, value });
  if (d.prop === 'padding' || d.prop === 'margin')
    return fourSides(d.value).map((v, i) => at(`${d.prop}-${SIDES[i]}`, v));
  if (d.prop === 'inset') return fourSides(d.value).map((v, i) => at(SIDES[i] as string, v));
  if (d.prop === 'border-radius' && !d.value.includes('/'))
    return fourSides(d.value).map((v, i) => at(`border-${CORNERS[i]}-radius`, v));
  const part = /^border-(width|style|color)$/.exec(d.prop);
  if (part) return fourSides(d.value).map((v, i) => at(`border-${SIDES[i]}-${part[1]}`, v));
  const border = /^(border|outline)(?:-(top|right|bottom|left))?$/.exec(d.prop);
  if (border) {
    const sides = border[1] === 'outline' ? [''] : border[2] ? [`-${border[2]}`] : SIDES.map((x) => `-${x}`);
    // A shorthand sets all three parts: those it leaves out go back to their initial values.
    const parts: Record<string, string> = { width: 'medium', style: 'none', color: 'currentcolor' };
    for (const token of spaces(d.value)) {
      const kind = BORDER_STYLES.test(token)
        ? 'style'
        : /^-?[\d.]/.test(token) || /^(thin|medium|thick)$/.test(token)
          ? 'width'
          : 'color';
      parts[kind] = token;
    }
    return sides.flatMap((side) =>
      Object.entries(parts).map(([kind, value]) => at(`${border[1]}${side}-${kind}`, value)),
    );
  }
  return [d];
}

/** Expands every declaration, then keeps the last value of each longhand (!important first). */
function expandAll(decls: Decl[]): Decl[] {
  const map = new Map<string, Decl>();
  for (const d of decls.flatMap(physical).flatMap(longhands)) {
    const prev = map.get(d.prop);
    if (prev?.important && !d.important) continue;
    map.set(d.prop, d);
  }
  return [...map.values()];
}

/** Tailwind's @property initial values for the custom properties React Email leaves in place. */
const TW_INITIAL: Record<string, string> = {
  '--tw-inset-shadow': '0 0 rgba(0,0,0,0)',
  '--tw-inset-ring-shadow': '0 0 rgba(0,0,0,0)',
  '--tw-ring-offset-shadow': '0 0 rgba(0,0,0,0)',
  '--tw-ring-shadow': '0 0 rgba(0,0,0,0)',
  '--tw-shadow': '0 0 rgba(0,0,0,0)',
  '--tw-border-style': 'solid',
  '--tw-ring-offset-width': '0px',
};

function resolveTwVars(value: string): string {
  let v = value;
  for (let i = 0; i < 4 && v.includes('var(--tw-'); i++)
    v = v.replace(
      /var\((--tw-[\w-]+)(?:,([^()]*(?:\([^()]*\))?[^()]*))?\)/g,
      (m, name: string, fallback?: string) => TW_INITIAL[name] ?? fallback?.trim() ?? m,
    );
  return v.replace(/rgb\((\d+) (\d+) (\d+) ?\/ ?([\d.]+)\)/g, 'rgba($1,$2,$3,$4)');
}

// ---------------------------------------------------------------------------------------------

export const NORMALIZATION_RULES: NormalizationRule[] = [
  {
    id: 'tw-initial-values',
    description:
      "React Email's unresolved `var(--tw-*)` references (in head rules, and `--tw-border-style`) are replaced by Tailwind's @property initial values or the var()'s fallback.",
    reason:
      'We resolve every custom property, because email clients drop var(). React Email resolves them in inline styles but leaves some in its head <style>, where the value means the same once resolved.',
    theirs: mapValues(resolveTwVars),
  },
  {
    id: 'color-mix-identity',
    description: '`color-mix(in <space>, C 100%, transparent)` is compared as `C`.',
    reason:
      'All of one color mixed with nothing is that color. We evaluate color-mix(), which email clients do not support; React Email leaves this form in place.',
    theirs: mapValues((v) =>
      v.replace(/color-mix\(in [\w-]+,\s*((?:[^(),]|\([^()]*\))+?)\s+100%,\s*transparent\)/g, '$1'),
    ),
  },
  {
    id: 'rgb-to-hex',
    description:
      "React Email's `rgb(r,g,b)` is written `#rrggbb`, and its `rgb(r,g,b,a)` is written `rgba(r, g, b, a)` (opaque when a is 1 or 100%).",
    reason:
      'Our convention: hex for opaque colors and rgba() for translucent ones, which every email client reads.',
    theirs: mapValues((v) =>
      v.replace(/rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+%?))?\)/g, (_m, r, g, b, a?: string) => {
        const alpha = a === undefined ? 1 : a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a);
        return alpha >= 1 ? toHex(Number(r), Number(g), Number(b)) : `rgba(${r},${g},${b},${trim(alpha, 3)})`;
      }),
    ),
  },
  {
    id: 'srgb-gamut-mapping',
    description:
      "For the Tailwind theme colors that lie outside sRGB (and a few rounding cases), React Email's per-channel clipping of the oklch() value is replaced by the color lightningcss writes for the same oklch(): CSS Color 4 gamut mapping (e.g. blue-500 `rgb(43,127,255)` → `#3080ff`).",
    reason:
      "Both start from the same oklch() in Tailwind's theme. Ours is lightningcss's sRGB fallback, which is what Tailwind's own lightningcss-based build writes for browsers without oklch(); React Email clamps each channel instead. Up to 22/255 apart on one channel (orange-400).",
    theirs: mapValues((v) =>
      v
        .replace(/#([0-9a-f]{6})\b/g, (m, h: string) => {
          const key = [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)).join(',');
          return GAMUT.get(key) ?? m;
        })
        .replace(/rgba\((\d+),(\d+),(\d+),/g, (m, r, g, b) => {
          const mapped = GAMUT.get(`${r},${g},${b}`);
          if (!mapped) return m;
          const [rr, gg, bb] = [1, 3, 5].map((i) => Number.parseInt(mapped.slice(i, i + 2), 16));
          return `rgba(${rr},${gg},${bb},`;
        }),
    ),
  },
  {
    id: 'named-colors',
    description: 'A CSS color name (`red`) and its hex (`#ff0000`) are the same color.',
    reason:
      'lightningcss writes the shortest form of a color, which for a few is its name; email clients all know the CSS named colors.',
    ours: mapValues(namedColorsToHex),
    theirs: mapValues(namedColorsToHex),
  },
  {
    id: 'hsl-to-hex',
    description: "React Email's `hsl(h,s%,l%)` is written as its hex.",
    reason: 'Our convention: colors as hex. Older Outlook builds do not read hsl().',
    theirs: mapValues((v) =>
      v.replace(/hsl\(([\d.]+),([\d.]+)%,([\d.]+)%\)/g, (_m, h, s, l) =>
        toHex(...hslToRgb(Number(h), Number(s) / 100, Number(l) / 100)),
      ),
    ),
  },
  {
    id: 'alpha-precision',
    description: 'Alpha values compared to two decimals (`0.50196` from `#…80` and `0.5`).',
    reason: 'An 8-digit hex alpha is in 1/255 steps; lightningcss rounds it to two decimals. Invisible.',
    ours: mapValues((v) =>
      v.replace(/rgba\((\d+,\d+,\d+),([\d.]+)\)/g, (_m, c, a) => `rgba(${c},${trim(Number(a), 2)})`),
    ),
    theirs: mapValues((v) =>
      v.replace(/rgba\((\d+,\d+,\d+),([\d.]+)\)/g, (_m, c, a) => `rgba(${c},${trim(Number(a), 2)})`),
    ),
  },
  {
    id: 'rem-to-px',
    description: "React Email's `rem` lengths are written in `px` at 16px to the rem.",
    reason: 'Our convention: email clients disagree on the root font size, and Outlook ignores rem.',
    theirs: mapValues((v) =>
      v.replace(/(-?\d*\.?\d+)rem\b/g, (_m, n: string) => `${trim(Number(n) * 16)}px`),
    ),
  },
  {
    id: 'calc-folding',
    description:
      'A calc() whose terms share one unit is folded to its result (`calc(50px + 48px)` → `98px`).',
    reason:
      'We let lightningcss evaluate calc() so email clients without calc() support still get a length; the value is the same.',
    theirs: mapValues(foldCalc),
  },
  {
    id: 'number-precision',
    description:
      'Numbers with more than four decimals are compared at four (`1.4285714285714286` and `1.42857`).',
    reason: 'lightningcss writes five or six significant digits; the difference is far below a pixel.',
    ours: mapValues((v) => v.replace(/\d+\.\d{5,}/g, (n) => trim(Number(n)))),
    theirs: mapValues((v) => v.replace(/\d+\.\d{5,}/g, (n) => trim(Number(n)))),
  },
  {
    id: 'leading-zero',
    description: 'A leading zero is added to decimals (`.85` → `0.85`).',
    reason: 'The same number; we always write the zero.',
    theirs: mapValues((v) => v.replace(/(^|[\s(,/-])\.(\d)/g, '$10.$2')),
  },
  {
    id: 'text-decoration-shorthand',
    description: '`text-decoration-line` is written as `text-decoration`.',
    reason: 'Our convention: Outlook and older clients know the text-decoration shorthand, not the longhand.',
    theirs: (decls) =>
      decls.map((d) => (d.prop === 'text-decoration-line' ? { ...d, prop: 'text-decoration' } : d)),
  },
  {
    id: 'font-family-quotes',
    description: 'Multi-word family names are single-quoted (`"Segoe UI"` → `\'Segoe UI\'`).',
    reason: 'Our convention: single quotes survive being placed inside a double-quoted MJML attribute.',
    theirs: (decls) =>
      decls.map((d) => (d.prop === 'font-family' ? { ...d, value: canonicalFamilies(d.value) } : d)),
    ours: (decls) =>
      decls.map((d) => (d.prop === 'font-family' ? { ...d, value: canonicalFamilies(d.value) } : d)),
  },
  {
    id: 'tailwind-theme-version',
    description:
      "React Email's `font-sans` stack (from the copy of Tailwind's theme.css it bundles) is replaced by the one in the installed tailwindcss@4.3.5.",
    reason:
      'React Email compiles with its own bundled copy of an older Tailwind theme; we use the installed tailwindcss, whose font-sans now starts with the system UI fonts by name.',
    theirs: (decls) =>
      decls.map((d) =>
        d.prop === 'font-family' && canonicalFamilies(d.value) === FONT_SANS.reactEmail
          ? { ...d, value: FONT_SANS.tailwind }
          : d,
      ),
  },
  {
    id: 'url-quotes',
    description: '`url("x.png")` and `url(x.png)` are compared without the quotes.',
    reason: 'lightningcss quotes URLs; the same URL either way.',
    ours: mapValues((v) => v.replace(/url\("([^"\s()]*)"\)/g, 'url($1)')),
  },
  {
    id: 'head-important',
    description:
      '`!important` is ignored on non-inlinable declarations (React Email adds it to all of them).',
    reason:
      'We add `!important` later, when the head CSS is rendered, so every head rule still overrides the inline style.',
    contexts: ['variant'],
    ours: (decls) => decls.map((d) => ({ ...d, important: false })),
    theirs: (decls) => decls.map((d) => ({ ...d, important: false })),
  },
  {
    id: 'vendor-prefixes',
    description:
      'A vendor-prefixed declaration or list item that has an unprefixed twin is dropped (`-webkit-backdrop-filter` in `transition-property`).',
    reason:
      'We drop the -ms- twins lightningcss adds for its IE target and keep the -webkit- ones Tailwind writes for Apple Mail; React Email keeps both. Compared without either.',
    ours: dropPrefixedTwins,
    theirs: dropPrefixedTwins,
  },
  {
    id: 'time-units',
    description: 'Times are compared in seconds (`150ms` → `0.15s`).',
    reason: 'lightningcss writes the shorter unit; the same duration.',
    theirs: mapValues((v) => v.replace(/\b(\d*\.?\d+)ms\b/g, (_m, n) => `${trim(Number(n) / 1000)}s`)),
  },
  {
    id: 'translate-single-value',
    description: '`translate: X 0` is compared as `translate: X`.',
    reason: 'A missing Y translation is 0; lightningcss drops it.',
    theirs: (decls) =>
      decls.map((d) =>
        d.prop === 'translate' ? { ...d, value: d.value.replace(/^(\S+) 0(px)?$/, '$1') } : d,
      ),
  },
  {
    id: 'scale-number',
    description: '`scale: 95% 95%` is compared as `scale: 0.95`.',
    reason: 'A percentage scale is the same as its number, and equal X and Y can be written once.',
    theirs: (decls) =>
      decls.map((d) => {
        if (d.prop !== 'scale') return d;
        const parts = d.value
          .split(' ')
          .map((p) => (p.endsWith('%') ? trim(Number(p.slice(0, -1)) / 100) : p));
        return {
          ...d,
          value: parts.length === 2 && parts[0] === parts[1] ? (parts[0] as string) : parts.join(' '),
        };
      }),
  },
  {
    id: 'gradient-default-direction',
    description: '`linear-gradient(to bottom, …)` is compared as `linear-gradient(…)`.',
    reason: '`to bottom` is the default direction; lightningcss drops it.',
    theirs: mapValues((v) => v.replace(/linear-gradient\(to bottom,/g, 'linear-gradient(')),
  },
  {
    id: 'filter-default-amount',
    description:
      '`grayscale(100%)` / `invert(100%)` / `sepia(100%)` are compared as `grayscale()` and so on.',
    reason:
      'An omitted amount defaults to 100%. We write it out for older email engines; React Email leaves it out.',
    ours: mapValues((v) => v.replace(/\b(grayscale|invert|sepia)\((100%|1)\)/g, '$1()')),
    theirs: mapValues((v) => v.replace(/\b(grayscale|invert|sepia)\((100%|1)\)/g, '$1()')),
  },
  {
    id: 'shadow-currentcolor',
    description: 'An explicit `currentcolor` in a `box-shadow` layer is dropped.',
    reason: 'A shadow with no color uses currentcolor; lightningcss drops it.',
    theirs: (decls) =>
      decls.map((d) =>
        d.prop === 'box-shadow'
          ? {
              ...d,
              value: splitTopLevel(d.value, ',')
                .map((l) => l.replace(/\s*\bcurrentcolor\b\s*/i, ' ').trim())
                .join(','),
            }
          : d,
      ),
  },
  {
    id: 'zero-length-unit',
    description: 'A zero length is compared without its unit (`0px` → `0`).',
    reason: 'lightningcss drops the unit of a zero length; the same length.',
    ours: mapValues((v) => v.replace(/(^|[\s,(])0(?:px|r?em)(?=$|[\s,)])/g, '$10')),
    theirs: mapValues((v) => v.replace(/(^|[\s,(])0(?:px|r?em)(?=$|[\s,)])/g, '$10')),
  },
  {
    id: 'opacity-number',
    description: '`opacity: 50%` is compared as `opacity: 0.5`.',
    reason: 'A percentage opacity is a newer CSS form; the number is read by every email client.',
    theirs: (decls) =>
      decls.map((d) =>
        d.prop === 'opacity' && d.value.endsWith('%')
          ? { ...d, value: trim(Number(d.value.slice(0, -1)) / 100) }
          : d,
      ),
  },
  {
    id: 'shadow-zero-spread',
    description:
      'A `box-shadow` layer with a zero spread is compared without it (`0 1px 3px 0 #000` → `0 1px 3px #000`).',
    reason: 'The spread defaults to 0; lightningcss drops it.',
    ours: (decls) => decls.map(dropZeroSpread),
    theirs: (decls) => decls.map(dropZeroSpread),
  },
  {
    id: 'logical-to-physical',
    description:
      "React Email's logical properties are compared as physical ones for left-to-right text (`padding-inline-start` → `padding-left`, `border-start-end-radius` → `border-top-right-radius`).",
    reason:
      'Most email clients do not know logical properties, so we write physical ones and assume left-to-right text.',
    theirs: (decls) => decls.flatMap(physical),
  },
  {
    id: 'shorthand-expansion',
    description:
      'Shorthands (`padding`, `margin`, `inset`, `border`, `border-*`, `outline`, `border-radius`) are expanded to longhands on both sides, in cascade order, before comparing.',
    reason:
      'lightningcss merges longhands into the shorthand (`padding: 8px 12px`); React Email keeps the longhands. The same box either way.',
    ours: expandAll,
    theirs: expandAll,
  },
  {
    id: 'equivalent-forms',
    description: '`aspect-ratio: 1/1` is compared as `1`, and `border-spacing: 8px 8px` as `8px`.',
    reason: 'lightningcss writes the shorter form of the same value.',
    theirs: (decls) =>
      decls.map((d) => {
        if (d.prop === 'aspect-ratio') return { ...d, value: d.value.replace(/^(\S+)\/1$/, '$1') };
        if (d.prop === 'border-spacing') return { ...d, value: d.value.replace(/^(\S+) \1$/, '$1') };
        return d;
      }),
  },
];

/** Drops a vendor-prefixed declaration or list item that has a standard twin. */
function dropPrefixedTwins(decls: Decl[]): Decl[] {
  const props = new Set(decls.map((d) => d.prop));
  return decls
    .filter((d) => !/^-(webkit|moz|ms)-/.test(d.prop) || !props.has(d.prop.replace(/^-\w+-/, '')))
    .map((d) => {
      const items = splitTopLevel(d.value, ',');
      if (items.length < 2) return d;
      const kept = items.filter(
        (i) => !/^-(webkit|moz|ms)-/.test(i) || !items.includes(i.replace(/^-\w+-/, '')),
      );
      return { ...d, value: kept.join(',') };
    });
}

function dropZeroSpread(d: Decl): Decl {
  if (d.prop !== 'box-shadow') return d;
  const layers = splitTopLevel(d.value, ',').map((layer) => {
    const parts = spaces(layer.trim());
    const inset = parts[0] === 'inset' ? 1 : 0;
    const lengths = parts.slice(inset).filter((p) => /^-?[\d.]/.test(p) || p.startsWith('calc('));
    // Spread, then blur, default to 0 when left out.
    for (const n of [4, 3]) {
      if (lengths.length === n && /^0(px)?$/.test(lengths[n - 1] as string)) {
        parts.splice(parts.lastIndexOf(lengths[n - 1] as string), 1);
        lengths.pop();
      }
    }
    return parts.join(' ');
  });
  return { ...d, value: layers.join(',') };
}

/**
 * Entries whose difference no rule covers but where our output is right or acceptable for email.
 */
export const CLASS_EXCEPTIONS: ClassException[] = [
  ...(
    [
      ['@sm:underline', 'base', ['text-decoration:underline']],
      ['starting:opacity-0', 'base', ['opacity:0']],
      ['@sm:hover:underline', 'variant', ['(hover:hover) &:hover: text-decoration:underline']],
      ['sm:@md:underline', 'variant', ['min:sm &: text-decoration:underline']],
    ] as const
  ).map(([classes, context, theirs]) => ({
    classes,
    context,
    reason:
      'Container queries and @starting-style are not supported by email clients. We accept the class with a warning diagnostic and write nothing.',
    ours: [],
    theirs: [...theirs],
  })),
  ...(
    [
      ['bg-linear-to-r', 'background-image:linear-gradient(var(--tw-gradient-stops))'],
      ['bg-linear-to-b', 'background-image:linear-gradient(var(--tw-gradient-stops))'],
      ['bg-radial', 'background-image:radial-gradient(var(--tw-gradient-stops))'],
    ] as const
  ).map(([classes, theirs]) => ({
    classes,
    context: 'base' as const,
    reason:
      'With no from-/via-/to- class the gradient has no stops. We drop the declaration; React Email keeps `var(--tw-gradient-stops)`, which email clients discard along with the declaration.',
    ours: [],
    theirs: [theirs],
  })),
  {
    classes: 'group',
    context: 'variant',
    reason:
      'A marker class: these rules style other elements (group-hover: descendants), never the element marked `group`. We give it a warning and write nothing for it; React Email counts every rule whose selector mentions the class.',
    ours: [],
    theirs: [
      '(hover:hover) & min:768 :is(:where(&):hover .md_group-hover_underline): text-decoration:underline',
      '(hover:hover) :is(:where(&):hover .group-hover_underline): text-decoration:underline',
    ],
  },
  {
    classes: 'leading-7 text-xl',
    context: 'base',
    reason:
      "Tailwind's text-* line height is `var(--tw-leading, …)`, which leading-* sets, so leading-7 wins whatever the order (28px). React Email resolves the variable without the element's other classes and gets text-xl's 1.4.",
    ours: ['line-height:28px'],
    theirs: ['line-height:1.4'],
  },
  {
    classes: 'tabular-nums slashed-zero',
    context: 'base',
    reason:
      "Tailwind's font-variant-numeric utilities compose through custom properties, so both apply. React Email resolves them per class and keeps only the last.",
    ours: ['font-variant-numeric:slashed-zero tabular-nums'],
    theirs: ['font-variant-numeric:slashed-zero'],
  },
  {
    classes: 'grayscale blur-sm',
    context: 'base',
    reason:
      "Tailwind's filter utilities compose through custom properties, so both filters apply. React Email resolves them per class and keeps only the last.",
    ours: ['filter:blur(8px) grayscale()'],
    theirs: ['filter:blur(8px)'],
  },
  {
    classes: 'container',
    context: 'variant',
    reason:
      "The container's max-width follows the sm breakpoint, which is MJML's 480px here and 40rem in React Email.",
    ours: ['min:sm &: max-width:480px'],
    theirs: ['min:sm &: max-width:640px'],
  },
  {
    classes: '[background:url(x.png)_no-repeat]',
    context: 'base',
    reason:
      'React Email drops the space between `url(x.png)` and `no-repeat`; ours keeps the two values apart.',
    ours: ['background:url(x.png) no-repeat'],
    theirs: ['background:url(x.png)no-repeat'],
  },
  {
    classes: 'bg-[position:center_top]',
    context: 'base',
    reason:
      'lightningcss writes `center top` as `top`: a single keyword centers the other axis. The same position.',
    ours: ['background-position:top'],
    theirs: ['background-position:center top'],
  },
];
