import { classTokens, type Decl } from './css.js';
import { DARK_MEDIA, type HeadRule, innerSelector, mobileMedia, renderRules, retarget } from './fallback.js';
import {
  type ClassRule,
  finishDeclarations,
  lightning,
  physicalProperties,
  readStylesheet,
  resolveVars,
  type VarLookup,
} from './lower.js';
import { attributeValue, collapseSides, mapDeclarations, type Suffix } from './mapping.js';
import { type AttrToken, lineLocator, scanMjml, type TagToken } from './scan.js';
import { MOBILE_BREAKPOINT } from './theme.js';
import type {
  ComponentSpec,
  Diagnostic,
  LightningCssLike,
  MjmlTailwindOptions,
  TransformResult,
} from './types.js';

export interface Design {
  build(candidates: string[]): string;
}

export interface TransformDeps {
  design: Design;
  lightningcss: LightningCssLike;
  components: Record<string, ComponentSpec>;
  /** Theme color custom properties → their dark value. */
  darkTokens: Map<string, string>;
  options: MjmlTailwindOptions;
}

/** Head components and mj-attributes helpers: there is no element to style. */
const NOT_STYLABLE = new Set([
  'mj-head',
  'mj-attributes',
  'mj-all',
  'mj-class',
  'mj-style',
  'mj-title',
  'mj-preview',
  'mj-font',
  'mj-breakpoint',
  'mj-html-attributes',
  'mj-html-attribute',
  'mj-selector',
]);
/** Components that render no element of their own to carry a css-class. */
const NO_CSS_CLASS = new Set(['mj-raw']);

interface Element {
  tag: TagToken;
  classAttr: AttrToken;
  classes: string[];
  spec?: ComponentSpec;
}

/** One element's declarations after lowering, before attribute mapping, by context. */
export interface LoweredElement {
  base: Decl[];
  /** From explicit dark: classes. */
  dark: Decl[];
  /** Theme colors' automatic dark twins. */
  autoDark: Decl[];
  /** From mobile: and max-sm: classes. */
  mobile: Decl[];
  /** Everything else (hover:, sm:, dark plus mobile...), one entry per Tailwind rule. */
  head: { rule: ClassRule; decls: Decl[] }[];
}

type Context = 'base' | 'dark' | 'mobile' | 'head';

export function transformSource(source: string, deps: TransformDeps, filename?: string): TransformResult {
  const { components, options } = deps;
  const diagnostics: Diagnostic[] = [];
  const locate = lineLocator(source);
  const scan = scanMjml(source, (name) => components[name]?.endingTag ?? false);
  const fallbackSeverity =
    options.onUnsupported === 'error' ? 'error' : options.onUnsupported === 'warn' ? 'warning' : 'info';

  const report = (
    d: Omit<Diagnostic, 'line' | 'column' | 'filename' | 'tag'> & { at: number; tag: TagToken },
  ): void => {
    const { line, column } = locate(d.at);
    const { at: _at, tag, ...rest } = d;
    diagnostics.push({ ...rest, tag: tag.name, line, column, ...(filename ? { filename } : {}) });
  };

  // 1. Collect elements and their classes.
  const elements: Element[] = [];
  for (const tag of scan.tags) {
    const classAttr = tag.attrs.find((a) => a.name.toLowerCase() === 'class');
    if (!classAttr) continue;
    if (/\{\{|\{%|<%|\$\{/.test(classAttr.value)) {
      report({
        severity: 'error',
        code: 'dynamic-class',
        message: `Template markers inside class on <${tag.name}> can't be compiled ahead of time; use static classes and choose between them outside the attribute.`,
        at: classAttr.start,
        tag,
      });
      continue;
    }
    const name = tag.name.toLowerCase();
    const spec = tag.kind === 'mj' ? components[name] : undefined;
    if (tag.kind === 'mj' && (NOT_STYLABLE.has(name) || !spec)) {
      report({
        severity: 'error',
        code: 'unsupported-on-tag',
        message:
          spec || NOT_STYLABLE.has(name)
            ? `<${tag.name}> has nothing to style, so class can't be used on it.`
            : `<${tag.name}> is not a known MJML component; register its attributes with the components option.`,
        at: classAttr.start,
        tag,
      });
      continue;
    }
    const classes = [...new Set(classAttr.value.split(/\s+/).filter(Boolean))];
    elements.push({ tag, classAttr, classes, ...(spec ? { spec } : {}) });
  }

  // Which classes leave a calc() that couldn't be folded: rare, so classes are only lowered one by
  // one for elements whose output has one.
  const byClass = new Map<string, LoweredElement | undefined>();
  const unfoldedCalc = (el: Element, lowered: LoweredElement): [string, string][] => {
    if (!hasCalc(lowered)) return [];
    const out: [string, string][] = [];
    for (const cls of el.classes) {
      if (!byClass.has(cls)) byClass.set(cls, lowerElements([[cls]], deps).lowered[0]);
      const own = byClass.get(cls);
      const decl = own && allDecls(own).find((d) => CALC.test(d.value));
      if (decl) out.push([cls, decl.prop]);
    }
    return out;
  };
  const { lowered, unknown, markers } = lowerElements(
    elements.map((e) => e.classes),
    deps,
  );
  elements.forEach((el, i) => {
    for (const [cls, reason] of markers[i] ?? [])
      report({
        severity: 'warning',
        code: 'unsupported-on-tag',
        message: `"${cls}" ${reason}.`,
        className: cls,
        at: el.classAttr.valueStart + classOffset(el.classAttr.value, cls),
        tag: el.tag,
      });
    for (const [cls, prop] of unfoldedCalc(el, lowered[i] as LoweredElement))
      report({
        severity: 'warning',
        code: 'unfolded-calc',
        message: `"${cls}" leaves calc() in ${prop}: its terms can't be folded into one length (percentages and lengths mixed, say), and Outlook and some other clients ignore calc(), so the declaration is dropped there.`,
        className: cls,
        at: el.classAttr.valueStart + classOffset(el.classAttr.value, cls),
        tag: el.tag,
      });
    for (const cls of unknown[i] ?? [])
      report({
        severity: 'error',
        code: 'unknown-class',
        message: `Unknown class "${cls}" on <${el.tag.name}>: Tailwind generated nothing for it.`,
        className: cls,
        at: el.classAttr.valueStart + classOffset(el.classAttr.value, cls),
        tag: el.tag,
      });
  });

  // 4. Rewrite each element.
  const edits: { start: number; end: number; text: string }[] = [];
  const inlineRules: HeadRule[] = [];
  const headRules: HeadRule[] = [];
  let usesDark = false;
  // Generated class names skip any mjtw-N the template already uses, so an author's class or an
  // earlier run's output can't pick up these rules.
  const taken = new Set(source.match(/\bmjtw-\d+\b/g) ?? []);
  let counter = 0;
  const nextName = (from: number): number => {
    let n = from + 1;
    while (taken.has(`mjtw-${n}`)) n++;
    return n;
  };

  elements.forEach((el, index) => {
    const b = lowered[index] as LoweredElement;
    const number = nextName(counter);
    const generated = `mjtw-${number}`;
    let needsClass = false;
    const fallbackProps: string[] = [];
    const name = el.tag.name.toLowerCase();
    const authorAttrs = new Map(el.tag.attrs.map((a) => [a.name.toLowerCase(), a.value]));
    const hasHref = authorAttrs.has('href');
    const target = `.${generated}${el.spec ? innerSelector(name, hasHref) : ''}`;

    const darkDecls = [...b.autoDark, ...b.dark];
    const newAttrs = new Map<string, string>();

    const addHead = (decls: Decl[], media: string[], inline = false) => {
      if (!decls.length) return;
      needsClass = true;
      fallbackProps.push(...decls.map((d) => d.prop));
      (inline ? inlineRules : headRules).push({ selector: target, media, decls });
    };

    if (el.spec) {
      const base = mapDeclarations(b.base, {
        tag: name,
        spec: el.spec,
        suffix: '',
        base: authorAttrs,
      });
      const inForce = new Map([...authorAttrs, ...base.attrs]);
      const variant = (decls: Decl[], suffix: Suffix) =>
        mapDeclarations(decls, { tag: name, spec: el.spec as ComponentSpec, suffix, base: inForce });
      const dark = variant(darkDecls, '--dark');
      const mobile = variant(b.mobile, '--responsive');
      for (const m of [base.attrs, dark.attrs, mobile.attrs]) for (const [k, v] of m) newAttrs.set(k, v);
      if (dark.attrs.size) usesDark = true;
      if (el.tag.inAttributes) {
        // Defaults have no element for a head rule, so head-only styles (hover:...) are reported too.
        const left = [
          ...base.leftovers,
          ...dark.leftovers,
          ...mobile.leftovers,
          ...b.head.flatMap((h) => h.decls),
        ];
        if (left.length) reportUnsupported(el, left);
      } else if (NO_CSS_CLASS.has(name)) {
        const left = [
          ...base.leftovers,
          ...dark.leftovers,
          ...mobile.leftovers,
          ...b.head.flatMap((h) => h.decls),
        ];
        if (left.length) reportUnsupported(el, left);
      } else {
        addHead(base.leftovers, [], true);
        addHead(dark.leftovers, [DARK_MEDIA]);
        addHead(mobile.leftovers, [mobileMedia()]);
      }
    } else {
      // HTML inside an ending tag: base styles inline, the rest in the head.
      const style = shorthandSides(b.base)
        .map((d) => `${d.prop}: ${d.value}${d.important ? ' !important' : ''}`)
        .join('; ');
      const existing = el.tag.attrs.find((a) => a.name.toLowerCase() === 'style');
      if (style) {
        if (existing) {
          // The author's text is kept as written; trimming only decides whether a separator is needed.
          const rest = existing.value;
          edits.push(
            setAttributeValue(source, existing, {
              generated: style,
              after: rest.trim() ? `; ${rest}` : rest,
            }),
          );
        } else newAttrs.set('style', style);
      }
      addHead(darkDecls, [DARK_MEDIA]);
      addHead(b.mobile, [mobileMedia()]);
    }

    if (!el.tag.inAttributes && !(el.spec && NO_CSS_CLASS.has(name))) {
      for (const h of b.head) {
        const decls = h.decls;
        if (!decls.length) continue;
        needsClass = true;
        fallbackProps.push(...decls.map((d) => d.prop));
        headRules.push({
          selector: retarget(h.rule.selector, h.rule.className, target),
          media: headMedia(h.rule.media),
          supports: h.rule.supports,
          decls,
        });
      }
    }

    if (needsClass) {
      counter = number;
      if (el.spec) {
        const existing = el.tag.attrs.find((a) => a.name.toLowerCase() === 'css-class');
        if (existing)
          edits.push(
            setAttributeValue(source, existing, {
              before: !existing.value.trim()
                ? existing.value
                : /\s$/.test(existing.value)
                  ? existing.value
                  : `${existing.value} `,
              generated,
            }),
          );
        else newAttrs.set('css-class', generated);
      }
      report({
        severity: fallbackSeverity,
        code: 'head-style-fallback',
        message: `<${el.tag.name}>: ${[...new Set(fallbackProps)].join(', ')} can't be expressed as MJML attributes here, so ${fallbackProps.length > 1 ? 'they go' : 'it goes'} in a head <mj-style> rule.`,
        at: el.classAttr.start,
        tag: el.tag,
      });
    }

    // Attributes the author already wrote are updated in place; class wins.
    let added = '';
    for (const [attr, value] of newAttrs) {
      const own = el.tag.attrs.find((a) => a.name.toLowerCase() === attr);
      if (own) {
        if (own.value !== value) {
          edits.push(setAttributeValue(source, own, { generated: value }));
          report({
            severity: 'warning',
            code: 'class-overrides-attribute',
            message: `<${el.tag.name}>: class sets ${attr}="${value}", replacing ${attr}="${own.value}".`,
            at: own.start,
            tag: el.tag,
          });
        }
        continue;
      }
      added += ` ${attr}="${attributeValue(value)}"`;
    }
    const replacement = !el.spec && needsClass ? ` class="${generated}"${added}` : added;
    edits.push(replaceClassAttribute(source, el.classAttr, replacement));
  });

  // 5. Head styles and the dark-mode switch on <mjml>.
  const headCss = [
    inlineRules.length ? `<mj-style inline="inline">\n${renderRules(inlineRules, false)}\n</mj-style>` : '',
    headRules.length ? `<mj-style>\n${renderRules(headRules, true)}\n</mj-style>` : '',
  ].filter(Boolean);
  if (headCss.length || usesDark) {
    if (!scan.root) {
      diagnostics.push({
        severity: 'error',
        code: 'invalid-source',
        message: 'No <mjml> root element, so head styles and support-dark-mode could not be added.',
        tag: 'mjml',
        line: 1,
        column: 1,
        ...(filename ? { filename } : {}),
      });
    } else {
      if (usesDark && !scan.root.attrs.some((a) => a.name.toLowerCase() === 'support-dark-mode'))
        edits.push({ start: scan.root.insertAt, end: scan.root.insertAt, text: ' support-dark-mode="true"' });
      if (headCss.length) {
        const css = headCss.join('\n');
        if (scan.headClose !== undefined) {
          const indent = lineIndent(source, scan.headClose);
          const text = indent === null ? `${css}\n` : `${css.replace(/\n/g, `\n${indent}`)}\n${indent}`;
          edits.push({ start: scan.headClose, end: scan.headClose, text });
        } else if (scan.head?.selfClosing) {
          edits.push({ start: scan.head.start, end: scan.head.end, text: `<mj-head>\n${css}\n</mj-head>` });
        } else
          edits.push({ start: scan.root.end, end: scan.root.end, text: `\n<mj-head>\n${css}\n</mj-head>` });
      }
    }
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let mjml = source;
  for (const e of edits) mjml = mjml.slice(0, e.start) + e.text + mjml.slice(e.end);
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return { mjml, diagnostics };

  function reportUnsupported(el: Element, decls: Decl[]): void {
    report({
      severity: 'error',
      code: 'unsupported-on-tag',
      message: `<${el.tag.name}>: ${[...new Set(decls.map((d) => d.prop))].join(', ')} has no MJML attribute here, and this tag can't take a head-style rule.`,
      at: el.classAttr.start,
      tag: el.tag,
    });
  }
}

/**
 * Tailwind → email-safe declarations for each element's class list, with one Tailwind build and one
 * lightningcss pass for all of them. Also returns, per element, the classes Tailwind didn't know.
 */
export function lowerElements(
  classLists: string[][],
  deps: Pick<TransformDeps, 'design' | 'lightningcss' | 'darkTokens' | 'options'>,
): { lowered: LoweredElement[]; unknown: string[][]; markers: [string, string][][] } {
  const candidates = new Set(classLists.flat());
  const sheet = candidates.size
    ? readStylesheet(
        lightning(deps.lightningcss, physicalProperties(deps.design.build([...candidates]))),
        candidates,
      )
    : undefined;
  const rulesByClass = new Map<string, ClassRule[]>();
  for (const rule of sheet?.rules ?? []) {
    const list = rulesByClass.get(rule.className);
    if (list) list.push(rule);
    else rulesByClass.set(rule.className, [rule]);
  }

  const globalLight: VarLookup = (n) => sheet?.globals.get(n) ?? sheet?.initials.get(n);
  const autoDark = deps.options.autoDark !== false && deps.darkTokens.size > 0;

  const blocks: Decl[][] = [];
  const addBlock = (decls: Decl[]) => blocks.push(decls) - 1;
  const unknown: string[][] = [];
  const markerLists: [string, string][][] = [];
  const indices: {
    base: number;
    dark: number;
    autoDark: number;
    mobile: number;
    head: { rule: ClassRule; block: number }[];
  }[] = [];
  for (const classes of classLists) {
    const rules: ClassRule[] = [];
    const missing: string[] = [];
    const markers: [string, string][] = [];
    for (const cls of classes) {
      const found = rulesByClass.get(cls);
      if (found) rules.push(...found);
      else if (sheet?.inert.has(cls)) markers.push([cls, sheet.inert.get(cls) as string]);
      else missing.push(cls);
    }
    unknown.push(missing);
    markerLists.push(markers);
    rules.sort((a, b) => a.order - b.order);

    const byContext: Record<Context, ClassRule[]> = { base: [], dark: [], mobile: [], head: [] };
    for (const rule of rules) byContext[contextOf(rule)].push(rule);

    // The element's own custom properties; an !important one keeps its value against later ones.
    const localVars = new Map<string, string>();
    const localImportant = new Map<string, string>();
    for (const r of byContext.base)
      for (const d of r.decls) {
        if (!d.prop.startsWith('--')) continue;
        if (d.important) localImportant.set(d.prop, d.value);
        else localVars.set(d.prop, d.value);
      }
    const lookupWith =
      (extra: Map<string, string> | null, dark: boolean): VarLookup =>
      (n) =>
        localImportant.get(n) ??
        sheet?.importantGlobals.get(n) ??
        extra?.get(n) ??
        localVars.get(n) ??
        (dark ? deps.darkTokens.get(n) : undefined) ??
        globalLight(n);
    const contextVars = (list: ClassRule[]) => {
      const m = new Map<string, string>();
      for (const r of list) for (const d of r.decls) if (d.prop.startsWith('--')) m.set(d.prop, d.value);
      return m;
    };
    const resolve = (list: ClassRule[], lookup: VarLookup): Decl[] =>
      list.flatMap((r) =>
        r.decls
          .filter((d) => !d.prop.startsWith('--'))
          .map((d) => ({ ...d, value: resolveVars(d.value, lookup) }))
          .filter((d) => d.value !== ''),
      );

    // Automatic dark twins compare the declarations that win the cascade in each mode, so a
    // theme color overridden by another class (or !important) gets no dark override.
    const autoDarkDecls: Decl[] = [];
    if (autoDark) {
      const lightWinners = winners(resolve(byContext.base, lookupWith(null, false)));
      const darkWinners = winners(resolve(byContext.base, lookupWith(null, true)));
      for (const [prop, d] of darkWinners)
        if (lightWinners.get(prop)?.value !== d.value) autoDarkDecls.push(d);
    }
    indices.push({
      base: addBlock(resolve(byContext.base, lookupWith(null, false))),
      dark: addBlock(resolve(byContext.dark, lookupWith(contextVars(byContext.dark), true))),
      autoDark: addBlock(autoDarkDecls),
      mobile: addBlock(resolve(byContext.mobile, lookupWith(contextVars(byContext.mobile), false))),
      head: byContext.head.map((rule) => ({
        rule,
        block: addBlock(resolve([rule], lookupWith(contextVars([rule]), rule.media.some(isDark)))),
      })),
    });
  }

  // Fold calc/color-mix/lab and pick email-safe values, in one lightningcss call.
  const finished = finishDeclarations(deps.lightningcss, blocks);
  const block = (i: number): Decl[] => finished[i] ?? [];
  const lowered = indices.map((x) => ({
    base: block(x.base),
    dark: block(x.dark),
    autoDark: block(x.autoDark),
    mobile: block(x.mobile),
    head: x.head.map((h) => ({ rule: h.rule, decls: block(h.block) })),
  }));
  return { lowered, unknown, markers: markerLists };
}

const CALC = /\bcalc\(/;

/** The declaration that wins for each property: the last, with !important beating normal ones. */
function winners(decls: Decl[]): Map<string, Decl> {
  const out = new Map<string, Decl>();
  for (const d of decls) {
    if (out.get(d.prop)?.important && !d.important) continue;
    out.set(d.prop, d);
  }
  return out;
}

function allDecls(el: LoweredElement): Decl[] {
  return [...el.base, ...el.dark, ...el.autoDark, ...el.mobile, ...el.head.flatMap((h) => h.decls)];
}

function hasCalc(el: LoweredElement): boolean {
  return allDecls(el).some((d) => CALC.test(d.value));
}

function contextOf(rule: ClassRule): Context {
  if (rule.supports.length) return 'head';
  const tokens = classTokens(rule.selector);
  const exact = tokens.length === 1 && tokens[0]?.start === 0 && tokens[0]?.end === rule.selector.length;
  if (!exact) return 'head';
  if (!rule.media.length) return 'base';
  if (rule.media.length === 1) {
    if (isDarkOnly(rule.media[0] as string)) return 'dark';
    if (isMobile(rule.media[0] as string)) return 'mobile';
  }
  return 'head';
}

/** Any query that involves dark mode: dark theme values apply to its custom properties. */
function isDark(media: string): boolean {
  return /prefers-color-scheme\s*:\s*dark/i.test(media);
}

/** Exactly `(prefers-color-scheme: dark)`: what --dark attributes can express. */
function isDarkOnly(media: string): boolean {
  return /^\(\s*prefers-color-scheme\s*:\s*dark\s*\)$/i.test(media.trim());
}

/** Tailwind's `max-sm:` (`not (min-width: 480px)`) and the `mobile:` custom variant. */
export function isMobile(media: string): boolean {
  const m = media.trim();
  const max = /^\(\s*max-width\s*:\s*([\d.]+)px\s*\)$/i.exec(m);
  // 479px is the mobile: variant and MJML's own --responsive bound; 479.98px is Tailwind's max-sm.
  // Any other bound is the author's, and keeps its own value in a head rule.
  if (max) return Number(max[1]) === MOBILE_BREAKPOINT - 1 || Number(max[1]) === MOBILE_BREAKPOINT - 0.02;
  const not = /^not\s*\(\s*min-width\s*:\s*([\d.]+)px\s*\)$/i.exec(m);
  if (not) return Number(not[1]) === MOBILE_BREAKPOINT;
  return false;
}

function headMedia(media: string[]): string[] {
  return media
    .filter((m) => !/^\(\s*hover\s*:\s*hover\s*\)$/i.test(m))
    .map((m) => (isDarkOnly(m) ? DARK_MEDIA : isMobile(m) ? mobileMedia() : m));
}

function classOffset(value: string, cls: string): number {
  const re = new RegExp(`(^|\\s)${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
  const m = re.exec(value);
  return m ? m.index + (m[1] as string).length : 0;
}

function spaceBefore(source: string, at: number): number {
  let i = at;
  while (i > 0 && /[ \t]/.test(source[i - 1] as string)) i--;
  return i;
}

/**
 * Rewrites an attribute's value in place, keeping its quote character. Only the generated text is
 * escaped for that quote; the author's own text (`before`, `after`) is kept exactly as written, so
 * a `{{ c "x" }}` marker in it passes through untouched. An unquoted or bare attribute gets double
 * quotes.
 */
function setAttributeValue(
  source: string,
  attr: AttrToken,
  parts: { before?: string; generated: string; after?: string },
): { start: number; end: number; text: string } {
  const quote = source[attr.valueStart - 1];
  const escaped =
    quote === "'" ? parts.generated.trim().replace(/'/g, '&#39;') : attributeValue(parts.generated);
  const text = `${parts.before ?? ''}${escaped}${parts.after ?? ''}`;
  // A bare attribute (`<mj-button disabled>`) has no value yet.
  if (!source.slice(attr.start, attr.end).includes('='))
    return { start: attr.end, end: attr.end, text: `="${text}"` };
  if (quote === "'" || quote === '"') return { start: attr.valueStart, end: attr.valueEnd, text };
  return { start: attr.valueStart, end: attr.valueEnd, text: `"${text}"` };
}

/** `padding-top/right/bottom/left` (or margin) all set alike in importance → one `padding`. */
function shorthandSides(decls: Decl[]): Decl[] {
  let out = decls;
  for (const box of ['padding', 'margin']) {
    const sides = ['top', 'right', 'bottom', 'left'].map((s) => out.find((d) => d.prop === `${box}-${s}`));
    if (sides.some((d) => !d) || new Set(sides.map((d) => d?.important)).size > 1) continue;
    const value = collapseSides(sides.map((d) => (d as Decl).value));
    const first = out.findIndex((d) => d.prop.startsWith(`${box}-`) && sides.includes(d));
    const rest = out.filter((d) => !sides.includes(d));
    rest.splice(first, 0, { prop: box, value, important: Boolean(sides[0]?.important) });
    out = rest;
  }
  return out;
}

/** The indentation before `at` when only whitespace precedes it on its line, else null. */
function lineIndent(source: string, at: number): string | null {
  const start = spaceBefore(source, at);
  return start === 0 || source[start - 1] === '\n' ? source.slice(start, at) : null;
}

/**
 * Swaps the class attribute for `replacement` (attributes, each with a leading space). A class on a
 * line of its own keeps that line's indentation, and the line goes when nothing replaces it.
 */
function replaceClassAttribute(
  source: string,
  attr: AttrToken,
  replacement: string,
): { start: number; end: number; text: string } {
  const indent = lineIndent(source, attr.start);
  const ownLine = indent !== null && /^[ \t]*(\r?\n|\/?>)/.test(source.slice(attr.end));
  if (!ownLine) return { start: spaceBefore(source, attr.start), end: attr.end, text: replacement };
  if (replacement) return { start: attr.start, end: attr.end, text: replacement.trimStart() };
  // Remove the whole line: from the end of the previous line to the end of the attribute.
  return { start: spaceBefore(source, attr.start) - 1, end: attr.end, text: '' };
}
