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
import type { Decl } from '../../src/core/css.js';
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

function classify(
  classes: string,
  context: Context,
  oursRaw: Decl[],
  theirsRaw: Decl[],
): Pick<Row, 'verdict' | 'why'> {
  const ours = canonical(oursRaw);
  const theirs = canonical(theirsRaw);
  if (key(ours) === key(theirs)) return { verdict: 'agree', why: '' };

  const rules = NORMALIZATION_RULES.filter((r) => !r.contexts || r.contexts.includes(context));
  const equalWith = (subset: NormalizationRule[]) => {
    const n = applyRules(subset, ours, theirs);
    return key(n.ours) === key(n.theirs);
  };
  if (equalWith(rules)) {
    // Name only the rules the match needs: those without which it no longer matches.
    const needed = rules.filter((r) => !equalWith(rules.filter((x) => x !== r)));
    const changed = rules.filter((r) => {
      const n = applyRules([r], ours, theirs);
      return key(n.ours) !== key(ours) || key(n.theirs) !== key(theirs);
    });
    return { verdict: 'deliberate', why: (needed.length ? needed : changed).map((r) => r.id).join(', ') };
  }
  const exception = CLASS_EXCEPTIONS.find((e) => e.classes === classes && e.context === context);
  if (exception) return { verdict: 'deliberate', why: `exception: ${exception.reason}` };

  const n = applyRules(rules, ours, theirs);
  const a = new Set(key(n.ours).split('; ').filter(Boolean));
  const b = new Set(key(n.theirs).split('; ').filter(Boolean));
  const onlyOurs = [...a].filter((x) => !b.has(x));
  const onlyTheirs = [...b].filter((x) => !a.has(x));
  return {
    verdict: 'unexpected',
    why: `after normalization, ours only: ${onlyOurs.join('; ') || '(none)'}; React Email only: ${onlyTheirs.join('; ') || '(none)'}`,
  };
}

// --- Display -----------------------------------------------------------------------------------

const show = (decls: Decl[]) =>
  decls.map((d) => `${d.prop}: ${d.value}${d.important ? ' !important' : ''}`).join('; ') || '(none)';

function oursVariant(l: LoweredClasses): { label: string; decls: Decl[]; text: string } {
  const groups: { label: string; at: string; decls: Decl[] }[] = [
    { label: 'dark', at: 'dark', decls: l.dark },
    { label: 'autoDark', at: 'auto-dark', decls: l.autoDark },
    { label: 'mobile', at: 'mobile', decls: l.mobile },
    ...l.head.map((h) => ({
      label: 'head',
      at: h.media.length ? `@media ${h.media.join(' and ')}` : '',
      decls: h.declarations,
    })),
  ].filter((g) => g.decls.length);
  const text = [
    ...new Set(groups.map((g) => (g.at ? `${g.at} { ${show(g.decls)} }` : `{ ${show(g.decls)} }`))),
  ];
  return {
    label: [...new Set(groups.map((g) => g.label))].join(' + ') || 'head',
    decls: groups.flatMap((g) => g.decls),
    text: text.join(' ') || '(none)',
  };
}

function theirsVariant(r: OracleResult): { decls: Decl[]; text: string } {
  const rules = r.rules.filter((x) => x.decls.length);
  const text = [
    ...new Set(
      rules.map((x) =>
        x.atRules.length ? `${x.atRules.join(' ')} { ${show(x.decls)} }` : `{ ${show(x.decls)} }`,
      ),
    ),
  ];
  return { decls: rules.flatMap((x) => x.decls), text: text.join(' ') || '(none)' };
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
    const ov = oursVariant(o);
    const tv = theirsVariant(t);
    const hasVariant = ov.decls.length > 0 || tv.decls.length > 0;
    if (o.base.length || t.base.length || !hasVariant) {
      rows.push({
        classes,
        context: 'base',
        label: 'base',
        ours: show(o.base),
        theirs: show(t.base),
        ...classify(classes, 'base', o.base, t.base),
      });
    }
    if (hasVariant) {
      rows.push({
        classes,
        context: 'variant',
        label: ov.label,
        ours: ov.text,
        theirs: tv.text,
        ...classify(classes, 'variant', ov.decls, tv.decls),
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
    "- **dark / mobile / head** rows compare our `dark`, `autoDark`, `mobile` and `head` declarations with the declarations of the head `<style>` rules that target the classes React Email left on the element, matched by property. Media queries and selectors are shown but not compared: our `sm` breakpoint is MJML's 480px (React Email's is 40rem), our selectors are Tailwind's, and React Email sanitizes class names.",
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
          '| Classes | Row | Why ours is right for email |',
          '| --- | --- | --- |',
          ...CLASS_EXCEPTIONS.map(
            (e) => `| ${cell(e.classes)} | ${e.context} | ${e.reason.replace(/\|/g, '\\|')} |`,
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
