import mjml2html from 'mjml';
import { createMjmlTailwind, type MjmlTailwind, type MjmlTailwindOptions } from '../src/index.js';

const instances = new Map<string, Promise<MjmlTailwind>>();

/** One compiled design per distinct options, shared across tests in a file. */
export function tw(options: MjmlTailwindOptions = {}): Promise<MjmlTailwind> {
  const key = JSON.stringify(options);
  const existing = instances.get(key);
  if (existing) return existing;
  const instance = createMjmlTailwind(options);
  instances.set(key, instance);
  return instance;
}

/** Wraps body content in a minimal MJML document. */
export function doc(body: string, head = ''): string {
  return `<mjml>${head ? `\n<mj-head>${head}</mj-head>` : ''}
<mj-body>
<mj-section>
<mj-column>
${body}
</mj-column>
</mj-section>
</mj-body>
</mjml>`;
}

export async function rewrite(source: string, options: MjmlTailwindOptions = {}) {
  return (await tw(options)).transform(source);
}

/** Rewrites, then renders with real MJML 6 under strict validation, so any invalid attribute throws. */
export async function render(source: string, options: MjmlTailwindOptions = {}) {
  const result = await rewrite(source, options);
  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length) throw new Error(`unexpected diagnostics: ${JSON.stringify(errors)}`);
  const out = await mjml2html(result.mjml, { validationLevel: 'strict' });
  return { ...result, html: out.html };
}

/** The attributes of the first `<tag ...>` in the rewritten MJML. */
export function attrsOf(mjml: string, tag: string): Record<string, string> {
  const m = new RegExp(`<${tag}(\\s[^>]*?)?/?>`).exec(mjml);
  const out: Record<string, string> = {};
  if (!m?.[1]) return out;
  for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) out[a[1] as string] = a[2] as string;
  return out;
}
