// Lowered CSS declarations → MJML attributes for one tag, following each component's
// allowedAttributes plus a small alias table (Tailwind's padding meaning, mx-auto, leaf backgrounds).

import { MJML_COLOR_NAMES } from '../generated/mjml-attributes.js';
import type { Decl } from './css.js';
import { indexOfTopLevel, splitSpaces } from './css.js';
import type { ComponentSpec } from './types.js';

/** `p-*` on these is their inner padding; elsewhere it is MJML's `padding`. */
const INNER_PADDING_TAGS = new Set(['mj-button']);

/** CSS properties whose MJML attribute has the same name and meaning. */
const DIRECT = new Set([
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
  'text-decoration',
  'width',
  'height',
  'max-height',
  'vertical-align',
  'direction',
  'background-position',
  'background-position-x',
  'background-position-y',
  'background-size',
  'background-repeat',
]);

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type Sides = Partial<Record<(typeof SIDES)[number], string>>;

export type Suffix = '' | '--dark' | '--responsive';

export interface MapContext {
  tag: string;
  spec: ComponentSpec;
  suffix: Suffix;
  /** Attribute values already in force for the base context (author's, then ours), for completing shorthands. */
  base: Map<string, string>;
}

export interface MapResult {
  attrs: Map<string, string>;
  /** Declarations no attribute could take: these become head-style rules. */
  leftovers: Decl[];
}

/** Last value per property, with !important beating normal declarations. */
export function collapse(decls: Decl[]): Map<string, Decl> {
  const out = new Map<string, Decl>();
  for (const d of decls) {
    if (d.prop.startsWith('--')) continue;
    const prev = out.get(d.prop);
    if (prev?.important && !d.important) continue;
    out.set(d.prop, d);
  }
  return out;
}

export function isLeafBlock(spec: ComponentSpec): boolean {
  return 'container-background-color' in spec.allowedAttributes;
}

export function mapDeclarations(decls: Decl[], ctx: MapContext): MapResult {
  const props = collapse(decls);
  const attrs = new Map<string, string>();
  const used = new Set<string>();
  const allowed = (name: string) => `${name}${ctx.suffix}` in ctx.spec.allowedAttributes;
  const set = (name: string, value: string, from: string[]): boolean => {
    const attr = `${name}${ctx.suffix}`;
    const type = ctx.spec.allowedAttributes[attr];
    if (type === undefined) return false;
    const clean = value.trim();
    if (!validFor(type, clean)) return false;
    attrs.set(attr, clean);
    for (const p of from) used.add(p);
    return true;
  };
  const take = (prop: string): string | undefined => props.get(prop)?.value;

  // Padding: Tailwind's meaning.
  const paddingAttr = INNER_PADDING_TAGS.has(ctx.tag) ? 'inner-padding' : 'padding';
  const padding = readSides(props, 'padding');
  if (padding.props.length) setSides(paddingAttr, padding.sides, padding.props);

  // Margins on leaf blocks: the space around them (MJML's padding), and auto → align.
  const margin = readSides(props, 'margin');
  if (margin.props.length && isLeafBlock(ctx.spec)) {
    const sides: Sides = { ...margin.sides };
    const { left, right } = sides;
    let ok = true;
    if (left === 'auto' || right === 'auto') {
      const align = left === 'auto' && right === 'auto' ? 'center' : left === 'auto' ? 'right' : 'left';
      ok = set('align', align, []);
      if (left === 'auto') delete sides.left;
      if (right === 'auto') delete sides.right;
    }
    if (ok) {
      if (SIDES.some((s) => sides[s] !== undefined)) {
        const merged: Sides = { ...(paddingAttr === 'padding' ? padding.sides : {}), ...sides };
        setSides('padding', merged, margin.props);
      } else for (const p of margin.props) used.add(p);
    }
  }

  // Backgrounds: a leaf block's background is its container's.
  const bg = take('background-color');
  if (bg !== undefined) {
    if (!set('background-color', bg, ['background-color']))
      set('container-background-color', bg, ['background-color']);
  }
  const bgImage = take('background-image');
  if (bgImage !== undefined) {
    const url = /^url\((['"]?)(.*)\1\)$/.exec(bgImage.trim());
    if (url) set('background-url', url[2] as string, ['background-image']);
  }

  const textAlign = take('text-align');
  if (textAlign !== undefined) {
    if (!set('text-align', textAlign, ['text-align'])) set('align', textAlign, ['text-align']);
  }

  const decoration = take('text-decoration-line');
  if (decoration !== undefined && !props.has('text-decoration'))
    set('text-decoration', decoration, ['text-decoration-line']);

  mapBorders();
  mapRadius();

  for (const [prop, decl] of props) {
    if (used.has(prop) || !DIRECT.has(prop)) continue;
    let value = decl.value;
    if (prop === 'line-height' && /^-?\d*\.?\d+$/.test(value)) value = `${round(Number(value) * 100)}%`;
    set(prop, value, [prop]);
  }

  const leftovers = [...props.values()].filter((d) => !used.has(d.prop));
  return { attrs, leftovers };

  function setSides(attr: string, sides: Sides, from: string[]): void {
    const complete = SIDES.every((s) => sides[s] !== undefined);
    if (complete) {
      set(attr, collapseSides(SIDES.map((s) => sides[s] as string)), from);
      return;
    }
    if (SIDES.every((s) => sides[s] === undefined || allowed(`${attr}-${s}`))) {
      const ok = SIDES.every((s) => sides[s] === undefined || set(`${attr}-${s}`, sides[s] as string, []));
      if (ok) for (const p of from) used.add(p);
      return;
    }
    const base = expandSides(ctx.base.get(attr) ?? ctx.spec.defaultAttributes?.[attr] ?? '0');
    set(attr, collapseSides(SIDES.map((s, i) => sides[s] ?? (base[i] as string))), from);
  }

  function mapBorders(): void {
    // mj-divider: its line is a border of its own, with separate width, style and color.
    if (
      allowed('border-width') ||
      (ctx.suffix === '--dark' && 'border-width' in ctx.spec.allowedAttributes)
    ) {
      for (const part of ['width', 'style', 'color'] as const) {
        const names = [`border-${part}`, ...SIDES.map((s) => `border-${s}-${part}`)].filter((p) =>
          props.has(p),
        );
        const last = names.at(-1);
        if (last !== undefined) set(`border-${part}`, take(last) as string, names);
      }
      return;
    }
    const colorOnly = ctx.suffix === '--dark';
    for (const side of ['', ...SIDES.map((s) => `-${s}`)]) {
      const prefix = `border${side}`;
      const width = take(`${prefix}-width`);
      const style = take(`${prefix}-style`);
      const color = take(`${prefix}-color`);
      const shorthand = take(prefix);
      if (colorOnly) {
        const c = color ?? (shorthand ? splitSpaces(shorthand).find(isColorish) : undefined);
        if (c !== undefined) set(`${prefix}-color`, c, [`${prefix}-color`, ...(shorthand ? [prefix] : [])]);
        continue;
      }
      if (shorthand !== undefined && width === undefined && style === undefined && color === undefined) {
        set(prefix, shorthand, [prefix]);
        continue;
      }
      if (width === undefined && style === undefined && color === undefined) continue;
      if (width === undefined && style === undefined) continue; // color alone has no border to color
      const value = [width ?? '1px', style ?? 'solid', color ?? 'currentcolor'].join(' ');
      set(prefix, value, [`${prefix}-width`, `${prefix}-style`, `${prefix}-color`, prefix]);
    }
    // Color classes with no border on this tag have nothing to color; let them fall back.
  }

  function mapRadius(): void {
    const all = take('border-radius');
    const corners = ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) =>
      take(`border-${c}-radius`),
    );
    if (all === undefined && corners.every((c) => c === undefined)) return;
    // Elliptical radii (`10px 20px / 5px`) have no MJML attribute; they go to the head fallback.
    if ([all, ...corners].some((v) => v !== undefined && indexOfTopLevel(v, '/') >= 0)) return;
    const base = expandSides(all ?? ctx.base.get('border-radius') ?? '0');
    const value = collapseSides(corners.map((c, i) => c ?? (base[i] as string)));
    const attr = allowed('border-radius') ? 'border-radius' : 'container-border-radius';
    set(attr, value, [
      'border-radius',
      'border-top-left-radius',
      'border-top-right-radius',
      'border-bottom-right-radius',
      'border-bottom-left-radius',
    ]);
  }
}

function readSides(props: Map<string, Decl>, name: string): { sides: Sides; props: string[] } {
  const sides: Sides = {};
  const used: string[] = [];
  const all = props.get(name);
  if (all) {
    const parts = expandSides(all.value);
    SIDES.forEach((s, i) => {
      sides[s] = parts[i];
    });
    used.push(name);
  }
  for (const s of SIDES) {
    const d = props.get(`${name}-${s}`);
    if (d) {
      sides[s] = d.value;
      used.push(`${name}-${s}`);
    }
  }
  return { sides, props: used };
}

export function expandSides(value: string): string[] {
  const p = splitSpaces(value.trim());
  const [t = '0', r = t, b = t, l = r] = p;
  return [t, r, b, l];
}

export function collapseSides([t, r, b, l]: string[]): string {
  if (t === r && r === b && b === l) return t as string;
  if (t === b && r === l) return `${t} ${r}`;
  if (r === l) return `${t} ${r} ${b}`;
  return `${t} ${r} ${b} ${l}`;
}

function isColorish(v: string): boolean {
  return /^(#|rgb|hsl)/.test(v) || MJML_COLOR_NAMES.includes(v.toLowerCase());
}

function round(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** A value for a double-quoted attribute: `"` escaped, so CSS such as `content: "don't"` survives. */
export function attributeValue(value: string): string {
  return value.trim().replace(/"/g, '&quot;');
}

/** MJML's own type checks (mjml-core/lib/types), so a generated value never fails validation. */
export function validFor(type: string, value: string): boolean {
  if (type === 'string') return true;
  if (type === 'color') {
    return (
      /^rgba\(\d{1,3},\s?\d{1,3},\s?\d{1,3},\s?\d(\.\d{1,3})?\)$/i.test(value) ||
      /^rgb\(\d{1,3},\s?\d{1,3},\s?\d{1,3}\)$/i.test(value) ||
      /^#([0-9a-f]{3}){1,2}$/i.test(value) ||
      MJML_COLOR_NAMES.includes(value)
    );
  }
  if (type === 'boolean') return /^(true|false)$/i.test(value);
  const integer = /^integer\((px)?\)$/.exec(type);
  if (integer) return integer[1] ? /^\d+(px)?$/.test(value) : /^\d+$/.test(value);
  const enumMatch = /^enum\((.*)\)$/.exec(type);
  if (enumMatch) return (enumMatch[1] as string).split(',').includes(value);
  const unit = /^(unit|unitWithNegative)\(([^)]*)\)(?:\{([^}]*)\})?$/.exec(type);
  if (unit) {
    const allowNeg = unit[1] === 'unitWithNegative' ? '-|' : '';
    const units = (unit[2] as string).split(',');
    const allowAuto = units.includes('auto') ? '|auto' : '';
    const unitAlt = units
      .filter((u) => u !== 'auto')
      .map((u) => u.replace(/[.*+?^${}()|[\]\\%]/g, '\\$&'))
      .join('|');
    const count = unit[3] ?? '1';
    return new RegExp(`^(((${allowNeg}\\d|,|\\.){1,}(${unitAlt})|0${allowAuto})( )?){${count}}$`).test(value);
  }
  return false;
}
