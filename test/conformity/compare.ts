// How the differential test compares our lowered declarations with React Email's: canonical
// values, cascade-aware keys, conditions by role, selectors relative to the tested classes, and
// group order where it decides which declaration wins.

import { classTokens, type Decl, splitTopLevel } from '../../src/core/css.js';
import type { LoweredClasses } from '../../src/index.js';
import { CLASS_EXCEPTIONS, type Context, NORMALIZATION_RULES, type NormalizationRule } from './allowlist.js';
import type { OracleResult } from './oracle.js';

export type Verdict = 'agree' | 'deliberate' | 'unexpected';

const STRING = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/;

/** Trivial whitespace only, outside quoted strings: `content: "a  b"` keeps both spaces. */
export function canonicalValue(value: string): string {
  return value
    .trim()
    .split(STRING)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\s+/g, ' ')
            .replace(/\s*,\s*/g, ',')
            .replace(/\s*\/\s*/g, '/')
            .replace(/\(\s+/g, '(')
            .replace(/\s+\)/g, ')'),
    )
    .join('');
}

export function canonical(decls: Decl[]): Decl[] {
  return decls.map((d) => ({
    prop: d.prop.trim().toLowerCase(),
    value: canonicalValue(d.value),
    important: d.important,
  }));
}

/**
 * Comparison key. Declarations of different properties don't compete, so their order is ignored;
 * those of one property keep their order (the last wins, earlier ones are fallbacks), with
 * immediate repeats folded.
 */
export function key(decls: Decl[]): string {
  const byProp = new Map<string, string[]>();
  for (const d of decls) {
    const values = byProp.get(d.prop) ?? [];
    const v = `${d.value}${d.important ? '!important' : ''}`;
    if (values.at(-1) !== v) values.push(v);
    byProp.set(d.prop, values);
  }
  return [...byProp]
    .map(([prop, values]) => `${prop}:${values.join(' > ')}`)
    .sort()
    .join('; ');
}

export function applyRules(
  rules: NormalizationRule[],
  ours: Decl[],
  theirs: Decl[],
): { ours: Decl[]; theirs: Decl[] } {
  let o = ours;
  let t = theirs;
  for (const rule of rules) {
    if (rule.ours) o = canonical(rule.ours(o));
    if (rule.theirs) t = canonical(rule.theirs(t));
  }
  return { ours: o, theirs: t };
}

/** Our `sm` breakpoint is MJML's 480px; React Email's is Tailwind's 40rem (640px). */
const SM = { ours: 480, theirs: 640 } as const;
export type Side = keyof typeof SM;

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, '');

/**
 * One media query feature, by role: `dark` (only the positive feature), `mobile`, `min:sm`,
 * `min:768`, or the squashed query itself, negations included.
 */
export function mediaPart(query: string, side: Side): string {
  const q = squash(query).replace(/(\d*\.?\d+)r?em\b/g, (_m, n: string) => `${Number(n) * 16}px`);
  if (q === '(prefers-color-scheme:dark)') return 'dark';
  let width = /^(not)?\((min|max)-width:([\d.]+)px\)$/.exec(q);
  let kind: 'min' | 'max' | undefined;
  let value = 0;
  if (width) {
    kind = (width[2] === 'min') !== Boolean(width[1]) ? 'min' : 'max';
    value = Math.round(Number(width[3]));
  } else {
    width = /^\(width(<|<=|>|>=)([\d.]+)px\)$/.exec(q);
    if (width) {
      kind = width[1]?.startsWith('>') ? 'min' : 'max';
      value = Math.round(Number(width[2]));
    }
  }
  if (!kind) return q;
  const sm = SM[side];
  const atSm = side === 'ours' ? value === sm || value === sm - 1 : value === sm;
  if (kind === 'max' && atSm) return 'mobile';
  return `${kind}:${atSm ? 'sm' : value}`;
}

/** A canonical condition from at-rule preludes (`@media …`, `@supports …`) or our context names. */
export function condition(parts: string[], side: Side): string {
  const out: string[] = [];
  for (const part of parts) {
    const m = /^@(media|supports)\s+([\s\S]*)$/i.exec(part.trim());
    if (!m) out.push(part);
    else if (m[1]?.toLowerCase() === 'supports') out.push(`supports ${squash(m[2] as string)}`);
    else for (const q of (m[2] as string).split(/\s+and\s+/i)) out.push(mediaPart(q, side));
  }
  return [...new Set(out)].sort().join(' & ');
}

/**
 * The selector with the tested element's classes replaced by `&`: `.hover\:underline:hover` →
 * `&:hover`. Other classes stay, so `.foo:hover &` and `.bar:hover &` remain different.
 */
export function selector(text: string, tested: ReadonlySet<string>): string {
  let out = '';
  let last = 0;
  for (const token of classTokens(text)) {
    // Other classes stay, in one spelling: Tailwind escapes `md:x` as `md\:x`, React Email writes `md_x`.
    const replacement = tested.has(token.name) ? '&' : `.${token.name.replace(/[^\w-]/g, '_')}`;
    out += `${text.slice(last, token.start)}${replacement}`;
    last = token.end;
  }
  return (out + text.slice(last))
    .replace(/\s*([>+~,])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Declarations by condition and selector, in the order the groups were written. */
export interface Groups {
  decls: Map<string, Decl[]>;
  /** Keys of the groups whose order decides the cascade (head rules), first-written first. */
  ordered: string[];
}

const groupKey = (cond: string, sel: string) => `${cond || 'always'} ${sel}`;

function add(groups: Groups, k: string, decls: Decl[], ordered: boolean): void {
  if (!decls.length) return;
  groups.decls.set(k, [...(groups.decls.get(k) ?? []), ...decls]);
  if (ordered && !groups.ordered.includes(k)) groups.ordered.push(k);
}

/** One group per selector in a selector list: `&:hover,&:focus` is two rules. */
function addSelectors(
  groups: Groups,
  cond: string,
  text: string,
  decls: Decl[],
  tested: ReadonlySet<string>,
) {
  for (const part of splitTopLevel(text, ','))
    add(groups, groupKey(cond, selector(part, tested)), decls, true);
}

export const emptyGroups = (): Groups => ({ decls: new Map(), ordered: [] });

export function oursGroups(l: LoweredClasses, classes: string): Groups {
  const tested = new Set(classes.split(/\s+/).filter(Boolean));
  const groups = emptyGroups();
  // --dark and --responsive attributes: MJML writes their rules, so their order is not ours.
  add(groups, groupKey('dark', '&'), [...l.autoDark, ...l.dark], false);
  add(groups, groupKey('mobile', '&'), l.mobile, false);
  for (const h of l.head) {
    const parts = [...h.supports.map((c) => `@supports ${c}`), ...h.media.map((m) => `@media ${m}`)];
    addSelectors(groups, condition(parts, 'ours'), h.selector, h.declarations, tested);
  }
  return groups;
}

export function theirsGroups(r: OracleResult): Groups {
  const tested = new Set(r.className.split(/\s+/).filter(Boolean));
  const groups = emptyGroups();
  for (const rule of r.rules)
    addSelectors(groups, condition(rule.atRules, 'theirs'), rule.selector, rule.decls, tested);
  return groups;
}

export const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Pairs of head groups whose relative order differs between the two sides, where it can decide
 * the winner: same selector, different conditions (treated as overlapping unless identical), and
 * at least one property in common.
 */
export function orderConflicts(ours: Groups, theirs: Groups): string[] {
  const conflicts: string[] = [];
  const both = ours.ordered.filter((k) => theirs.ordered.includes(k));
  const sel = (k: string) => k.slice(k.indexOf(' ') + 1);
  const props = (g: Groups, k: string) => new Set((g.decls.get(k) ?? []).map((d) => d.prop));
  for (let i = 0; i < both.length; i++)
    for (let j = i + 1; j < both.length; j++) {
      const a = both[i] as string;
      const b = both[j] as string;
      if (sel(a) !== sel(b)) continue;
      const shared = [...props(ours, a)].some((p) => props(ours, b).has(p) && props(theirs, a).has(p));
      if (!shared) continue;
      if (theirs.ordered.indexOf(a) > theirs.ordered.indexOf(b)) conflicts.push(`${a} before ${b}`);
    }
  return conflicts;
}

export function classify(
  classes: string,
  context: Context,
  oursRaw: Groups,
  theirsRaw: Groups,
): { verdict: Verdict; why: string } {
  const keys = [...new Set([...oursRaw.decls.keys(), ...theirsRaw.decls.keys()])].sort();
  const ours = new Map(keys.map((k) => [k, canonical(oursRaw.decls.get(k) ?? [])]));
  const theirs = new Map(keys.map((k) => [k, canonical(theirsRaw.decls.get(k) ?? [])]));
  const get = (m: Map<string, Decl[]>, k: string) => m.get(k) ?? [];
  const order = orderConflicts(oursRaw, theirsRaw);
  const orderWhy = order.length ? `; group order differs: ${order.join('; ')}` : '';

  const rules = NORMALIZATION_RULES.filter((r) => !r.contexts || r.contexts.includes(context));
  if (!order.length) {
    if (keys.every((k) => key(get(ours, k)) === key(get(theirs, k)))) return { verdict: 'agree', why: '' };
    const equalWith = (subset: NormalizationRule[]) =>
      keys.every((k) => {
        const n = applyRules(subset, get(ours, k), get(theirs, k));
        return key(n.ours) === key(n.theirs);
      });
    if (equalWith(rules)) {
      // Name only the rules the match needs: those without which it no longer matches.
      const needed = rules.filter((r) => !equalWith(rules.filter((x) => x !== r)));
      const changed = rules.filter((r) =>
        keys.some((k) => {
          const n = applyRules([r], get(ours, k), get(theirs, k));
          return key(n.ours) !== key(get(ours, k)) || key(n.theirs) !== key(get(theirs, k));
        }),
      );
      return { verdict: 'deliberate', why: (needed.length ? needed : changed).map((r) => r.id).join(', ') };
    }
  }

  // What still differs, per condition and selector, after every rule.
  const onlyOurs: string[] = [];
  const onlyTheirs: string[] = [];
  for (const k of keys) {
    const n = applyRules(rules, get(ours, k), get(theirs, k));
    const a = new Set(key(n.ours).split('; ').filter(Boolean));
    const b = new Set(key(n.theirs).split('; ').filter(Boolean));
    const label = (x: string) => (context === 'base' ? x : `${k}: ${x}`);
    onlyOurs.push(...[...a].filter((x) => !b.has(x)).map(label));
    onlyTheirs.push(...[...b].filter((x) => !a.has(x)).map(label));
  }
  const diff = `ours only: ${onlyOurs.join('; ') || '(none)'}; React Email only: ${onlyTheirs.join('; ') || '(none)'}`;
  const exception = CLASS_EXCEPTIONS.find((e) => e.classes === classes && e.context === context);
  if (
    !order.length &&
    exception &&
    sameSet(onlyOurs, exception.ours) &&
    sameSet(onlyTheirs, exception.theirs)
  )
    return { verdict: 'deliberate', why: `exception: ${exception.reason}` };
  return {
    verdict: 'unexpected',
    why: exception
      ? `differs from the exception's expected difference; after normalization, ${diff}${orderWhy}`
      : `after normalization, ${diff}${orderWhy}`,
  };
}
