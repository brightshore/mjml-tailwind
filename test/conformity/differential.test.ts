// Differential conformity with React Email: every entry of classes.ts is lowered by us and
// rendered by React Email's <Tailwind>, and the declarations are compared. Each row is "agree",
// "deliberate" (equal once the allowlist's normalization rules or a per-class exception apply) or
// "unexpected". The comparison is written to docs/conformity-react-email.md: run with
// UPDATE_CONFORMITY=1 to rewrite it; otherwise the test fails when it is stale.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classTokens, type Decl, splitTopLevel } from '../../src/core/css.js';
import type { LoweredClasses } from '../../src/index.js';
import { tw } from '../helpers.js';
import { CLASS_EXCEPTIONS, type Context, NORMALIZATION_RULES, type NormalizationRule } from './allowlist.js';
import { CONFORMITY_CLASSES, SKIPPED_FIXTURE_CLASSES } from './classes.js';
import { type OracleResult, reactEmail } from './oracle.js';

const REPORT_PATH = fileURLToPath(new URL('../../docs/conformity-react-email.md', import.meta.url));
const UPDATE = process.env.UPDATE_CONFORMITY === '1';

type Verdict = 'agree' | 'deliberate' | 'unexpected';

interface Row {
  classes: string;
  context: Context;
  /** Which of our contexts the row covers (base, dark, mobile, head…). */
  label: string;
  ours: string;
  theirs: string;
  verdict: Verdict;
  why: string;
}

// --- Canonical forms ---------------------------------------------------------------------------

/** Trivial whitespace only: runs of spaces, and spaces around commas, slashes and parentheses. */
function canonicalValue(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')');
}

function canonical(decls: Decl[]): Decl[] {
  return decls.map((d) => ({
    prop: d.prop.trim().toLowerCase(),
    value: canonicalValue(d.value),
    important: d.important,
  }));
}

/** Order-insensitive comparison key: the set of `prop:value[!important]`. */
function key(decls: Decl[]): string {
  return [...new Set(decls.map((d) => `${d.prop}:${d.value}${d.important ? '!important' : ''}`))]
    .sort()
    .join('; ');
}

function applyRules(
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

/** Declarations by condition and selector: `@media (hover:hover) &:hover` → declarations. */
type Groups = Map<string, Decl[]>;

/** Our `sm` breakpoint is MJML's 480px; React Email's is Tailwind's 40rem (640px). */
const SM = { ours: 480, theirs: 640 } as const;
type Side = keyof typeof SM;

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, '');

/** One media query feature, by role: `dark`, `mobile`, `min:sm`, `min:768`, `(hover:hover)`… */
function mediaPart(query: string, side: Side): string {
  const q = squash(query).replace(/(\d*\.?\d+)r?em\b/g, (_m, n: string) => `${Number(n) * 16}px`);
  if (/prefers-color-scheme:dark/.test(q)) return 'dark';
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
function condition(parts: string[], side: Side): string {
  const out: string[] = [];
  for (const part of parts) {
    const m = /^@(media|supports)\s+([\s\S]*)$/i.exec(part.trim());
    if (!m) out.push(part);
    else if (m[1]?.toLowerCase() === 'supports') out.push(`supports ${squash(m[2] as string)}`);
    else for (const q of (m[2] as string).split(/\s+and\s+/i)) out.push(mediaPart(q, side));
  }
  return [...new Set(out)].sort().join(' & ');
}

/** The selector with every class replaced by `&`: `.hover\:underline:hover` → `&:hover`. */
function selector(text: string): string {
  let out = '';
  let last = 0;
  for (const token of classTokens(text)) {
    out += `${text.slice(last, token.start)}&`;
    last = token.end;
  }
  return (out + text.slice(last))
    .replace(/\s*([>+~,])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const groupKey = (cond: string, sel: string) => `${cond || 'always'} ${sel}`;

function add(groups: Groups, k: string, decls: Decl[]): void {
  if (!decls.length) return;
  groups.set(k, [...(groups.get(k) ?? []), ...decls]);
}

/** One group per selector in a selector list: `&:hover,&:focus` is two rules. */
function addSelectors(groups: Groups, cond: string, text: string, decls: Decl[]): void {
  for (const part of splitTopLevel(text, ',')) add(groups, groupKey(cond, selector(part)), decls);
}

function oursGroups(l: LoweredClasses): Groups {
  const groups: Groups = new Map();
  add(groups, groupKey('dark', '&'), [...l.autoDark, ...l.dark]);
  add(groups, groupKey('mobile', '&'), l.mobile);
  for (const h of l.head) {
    const parts = [...h.supports.map((c) => `@supports ${c}`), ...h.media.map((m) => `@media ${m}`)];
    addSelectors(groups, condition(parts, 'ours'), h.selector, h.declarations);
  }
  return groups;
}

function theirsGroups(r: OracleResult): Groups {
  const groups: Groups = new Map();
  for (const rule of r.rules)
    addSelectors(groups, condition(rule.atRules, 'theirs'), rule.selector, rule.decls);
  return groups;
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

function classify(
  classes: string,
  context: Context,
  oursRaw: Groups,
  theirsRaw: Groups,
): Pick<Row, 'verdict' | 'why'> {
  const keys = [...new Set([...oursRaw.keys(), ...theirsRaw.keys()])].sort();
  const ours = new Map(keys.map((k) => [k, canonical(oursRaw.get(k) ?? [])]));
  const theirs = new Map(keys.map((k) => [k, canonical(theirsRaw.get(k) ?? [])]));
  const get = (m: Map<string, Decl[]>, k: string) => m.get(k) ?? [];
  if (keys.every((k) => key(get(ours, k)) === key(get(theirs, k)))) return { verdict: 'agree', why: '' };

  const rules = NORMALIZATION_RULES.filter((r) => !r.contexts || r.contexts.includes(context));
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
  if (exception && sameSet(onlyOurs, exception.ours) && sameSet(onlyTheirs, exception.theirs))
    return { verdict: 'deliberate', why: `exception: ${exception.reason}` };
  return {
    verdict: 'unexpected',
    why: exception
      ? `differs from the exception's expected difference; after normalization, ${diff}`
      : `after normalization, ${diff}`,
  };
}

// --- Display -----------------------------------------------------------------------------------

const show = (decls: Decl[]) =>
  decls.map((d) => `${d.prop}: ${d.value}${d.important ? ' !important' : ''}`).join('; ') || '(none)';

const showGroups = (groups: Groups) =>
  [...groups].map(([k, decls]) => `${k} { ${show(decls)} }`).join(' ') || '(none)';

function oursLabel(l: LoweredClasses): string {
  const labels = [
    ...(l.dark.length ? ['dark'] : []),
    ...(l.autoDark.length ? ['autoDark'] : []),
    ...(l.mobile.length ? ['mobile'] : []),
    ...(l.head.some((h) => h.declarations.length) ? ['head'] : []),
  ];
  return labels.join(' + ') || 'head';
}

// --- Build -------------------------------------------------------------------------------------

function version(pkg: string): string {
  const require = createRequire(import.meta.url);
  return (JSON.parse(readFileSync(require.resolve(`${pkg}/package.json`), 'utf8')) as { version: string })
    .version;
}

function reactEmailVersion(): string {
  const path = fileURLToPath(new URL('../../node_modules/react-email/package.json', import.meta.url));
  return (JSON.parse(readFileSync(path, 'utf8')) as { version: string }).version;
}

async function build(): Promise<{ rows: Row[]; report: string }> {
  const instance = await tw();
  // One Tailwind build that knows every candidate, so each lower() below reuses it.
  instance.lower(CONFORMITY_CLASSES.join(' '));
  const [theirs, ours] = await Promise.all([
    reactEmail(CONFORMITY_CLASSES),
    Promise.resolve(CONFORMITY_CLASSES.map((c) => instance.lower(c))),
  ]);

  const rows: Row[] = [];
  CONFORMITY_CLASSES.forEach((classes, i) => {
    const o = ours[i] as LoweredClasses;
    const t = theirs[i] as OracleResult;
    const og = oursGroups(o);
    const tg = theirsGroups(t);
    const hasVariant = og.size > 0 || tg.size > 0;
    if (o.base.length || t.base.length || !hasVariant) {
      rows.push({
        classes,
        context: 'base',
        label: 'base',
        ours: show(o.base),
        theirs: show(t.base),
        ...classify(classes, 'base', new Map([['', o.base]]), new Map([['', t.base]])),
      });
    }
    if (hasVariant) {
      rows.push({
        classes,
        context: 'variant',
        label: oursLabel(o),
        ours: showGroups(og),
        theirs: showGroups(tg),
        ...classify(classes, 'variant', og, tg),
      });
    }
    if (o.unknown.length) {
      const row = rows.at(-1) as Row;
      row.ours = `${row.ours} (unknown: ${o.unknown.join(' ')})`;
    }
  });
  return { rows, report: renderReport(rows) };
}

function cell(text: string): string {
  return `\`${text.replace(/`/g, "'").replace(/\|/g, '\\|')}\``;
}

function renderReport(rows: Row[]): string {
  const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  const entries = new Set(rows.map((r) => r.classes)).size;
  const lines = [
    '# Differential conformity with React Email',
    '',
    '<!-- Generated by test/conformity/differential.test.ts. Regenerate with UPDATE_CONFORMITY=1. -->',
    '',
    `For each of the ${entries} class lists in \`test/conformity/classes.ts\`, our lowered declarations (after Tailwind and the email-safe lowering, before MJML attribute mapping) are compared with what React Email's \`<Tailwind>\` component renders for a \`<div>\` with the same classes.`,
    '',
    `- React Email: \`react-email@${reactEmailVersion()}\`, default config (no \`pixelBasedPreset\`), all entries rendered in one \`<Tailwind><Html><Head/><Body>\`.`,
    `- Tailwind: \`tailwindcss@${version('tailwindcss')}\` for both. React Email compiles with its own bundled copy of Tailwind's theme.css and utilities.css; we use the installed ones.`,
    "- **base** rows compare our `base` declarations with the element's inline `style`.",
    "- **dark / mobile / head** rows compare our `dark`, `autoDark`, `mobile` and `head` declarations with the head `<style>` rules that target the classes React Email left on the element, group by group: one group per condition (`@media` and `@supports`) and selector. Class names in selectors become `&` (`&:hover`), since ours are Tailwind's and React Email sanitizes them. Breakpoints are compared by role: `min:sm` is our 480px and React Email's 40rem, and `mobile` is our `max-sm`/`mobile` context and React Email's `max-sm` query. A pseudo-class or condition on one side only shows up as its own group, and the row is unexpected.",
    '- Values are compared after trivial whitespace normalization, order-insensitively.',
    '',
    '| Verdict | Rows |',
    '| --- | --- |',
    `| agree | ${count('agree')} |`,
    `| deliberate | ${count('deliberate')} |`,
    `| unexpected | ${count('unexpected')} |`,
    `| **total** | ${rows.length} |`,
    '',
    '## Normalization rules',
    '',
    'A **deliberate** row matches once these rules are applied; its reason names the rules the match needs.',
    '',
    '| Rule | What it does | Why |',
    '| --- | --- | --- |',
    ...NORMALIZATION_RULES.map(
      (r) =>
        `| \`${r.id}\` | ${r.description.replace(/\|/g, '\\|')}${r.contexts ? ` (${r.contexts.join(', ')} rows only)` : ''} | ${r.reason.replace(/\|/g, '\\|')} |`,
    ),
    '',
    '## Per-class exceptions',
    '',
    ...(CLASS_EXCEPTIONS.length
      ? [
          'Each exception accepts only the difference it names; any other difference is unexpected.',
          '',
          '| Classes | Row | Ours only | React Email only | Why ours is right for email |',
          '| --- | --- | --- | --- | --- |',
          ...CLASS_EXCEPTIONS.map(
            (e) =>
              `| ${cell(e.classes)} | ${e.context} | ${cell(e.ours.join('; ') || '(none)')} | ${cell(e.theirs.join('; ') || '(none)')} | ${e.reason.replace(/\|/g, '\\|')} |`,
          ),
        ]
      : ['None.']),
    '',
    '## Fixture classes not compared',
    '',
    'React Email compiles nothing for these with its default config:',
    '',
    ...SKIPPED_FIXTURE_CLASSES.map((s) => `- \`${s.className}\`: ${s.reason}`),
    '',
    '## Results',
    '',
    '| Class(es) | Context | Ours | React Email | Verdict | Reason / rule |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${cell(r.classes)} | ${r.label} | ${cell(r.ours)} | ${cell(r.theirs)} | ${r.verdict === 'unexpected' ? '**unexpected**' : r.verdict} | ${r.why.replace(/\|/g, '\\|')} |`,
    ),
    '',
  ];
  return lines.join('\n');
}

const { rows, report } = await build();
if (UPDATE) {
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, report);
}

const unexpected = rows.filter((r) => r.verdict === 'unexpected');

describe('differential conformity with React Email', () => {
  it('has no unexpected differences', () => {
    const message = unexpected
      .map((r) => `${r.classes} [${r.label}]\n    ours:  ${r.ours}\n    theirs: ${r.theirs}\n    ${r.why}`)
      .join('\n');
    expect(unexpected.length, `unexpected differences:\n${message}`).toBe(0);
  });

  it('has an up-to-date report (regenerate with UPDATE_CONFORMITY=1)', () => {
    expect(existsSync(REPORT_PATH), `${REPORT_PATH} is missing`).toBe(true);
    expect(readFileSync(REPORT_PATH, 'utf8')).toBe(report);
  });
});
