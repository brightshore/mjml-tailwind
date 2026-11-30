// The portable core: no Node APIs. Callers supply lightningcss and a way to load Tailwind's
// stylesheets; the Node entry and the portable bundle do both for you.

import { compile } from 'tailwindcss';
import { MJML_COMPONENTS, MJML_VERSION } from '../generated/mjml-attributes.js';
import { designCss, themeCssFor, themeTokens } from './theme.js';
import { type Design, lowerElements, transformSource } from './transform.js';
import type {
  Diagnostic,
  LoadStylesheet,
  MjmlTailwind,
  MjmlTailwindOptions,
  TransformResult,
} from './types.js';

export type * from './types.js';
export { MJML_COMPONENTS, MJML_VERSION };

export class MjmlTailwindError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(diagnostics: Diagnostic[]) {
    super(
      `mjml-tailwind found ${diagnostics.length} error(s):\n${diagnostics.map(formatDiagnostic).join('\n')}`,
    );
    this.name = 'MjmlTailwindError';
    this.diagnostics = diagnostics;
  }
}

/** `file:line:col severity code message`, the way compilers print them. */
export function formatDiagnostic(d: Diagnostic): string {
  return `${d.filename ?? '<input>'}:${d.line}:${d.column} ${d.severity} ${d.code} ${d.message}`;
}

/** Throws MjmlTailwindError when the result has any error diagnostics. */
export function assertNoErrors(result: TransformResult): TransformResult {
  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length) throw new MjmlTailwindError(errors);
  return result;
}

async function createDesign(options: MjmlTailwindOptions): Promise<Design> {
  const fromOptions = options.tailwindStylesheets;
  const builtIn: LoadStylesheet = async (id, base) => {
    const name = id === 'tailwindcss' ? 'tailwindcss/index.css' : id;
    if (fromOptions && name === 'tailwindcss/theme.css')
      return { path: name, base, content: fromOptions.theme };
    if (fromOptions && name === 'tailwindcss/utilities.css')
      return { path: name, base, content: fromOptions.utilities };
    throw new Error(
      `mjml-tailwind: no loader for "${id}". Pass loadStylesheet (or use the Node entry or the portable bundle).`,
    );
  };
  const loadStylesheet: LoadStylesheet = options.loadStylesheet
    ? async (id, base) => {
        if (fromOptions && /^tailwindcss\/(theme|utilities)\.css$/.test(id)) return builtIn(id, base);
        return (options.loadStylesheet as LoadStylesheet)(id, base);
      }
    : builtIn;
  const input = `@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);
${designCss(options)}`;
  const compiler = await compile(input, {
    base: options.base ?? '/',
    loadStylesheet,
    loadModule: async (id, base, hint) => {
      if (!options.loadModule) throw new Error(`mjml-tailwind: no loadModule for @${hint} "${id}".`);
      return options.loadModule(id, base, hint as 'plugin' | 'config');
    },
  } as Parameters<typeof compile>[1]);
  return { build: (candidates) => compiler.build(candidates) };
}

/** Compiles the Tailwind design once; `transform` then costs about a millisecond per template. */
export async function createMjmlTailwind(options: MjmlTailwindOptions = {}): Promise<MjmlTailwind> {
  const lightningcss = options.lightningcss;
  if (!lightningcss) {
    throw new Error(
      'mjml-tailwind/core needs options.lightningcss: pass lightningcss or an initialized lightningcss-wasm.',
    );
  }
  const design = await createDesign(options);
  const deps = {
    design,
    lightningcss,
    components: { ...MJML_COMPONENTS, ...options.components },
    darkTokens: themeTokens(options.theme).dark,
    options,
  };
  return {
    async transform(source, opts) {
      return transformSource(source, deps, opts?.filename ?? options.filename);
    },
    lower(classes) {
      const list = [...new Set(classes.split(/\s+/).filter(Boolean))];
      const { lowered, unknown } = lowerElements([list], deps);
      const el = lowered[0] as NonNullable<(typeof lowered)[0]>;
      return {
        base: el.base,
        dark: el.dark,
        autoDark: el.autoDark,
        mobile: el.mobile,
        head: el.head.map((h) => ({
          selector: h.rule.selector,
          media: h.rule.media,
          supports: h.rule.supports,
          declarations: h.decls,
        })),
        unknown: unknown[0] ?? [],
      };
    },
    themeCss: () => themeCssFor(options),
  };
}

/** One-off rewrite. For many templates, create one instance with createMjmlTailwind and reuse it. */
export async function tailwindToMjml(
  source: string,
  options: MjmlTailwindOptions = {},
): Promise<TransformResult> {
  return (await createMjmlTailwind(options)).transform(source);
}

export { themeCssFor as themeCss };
