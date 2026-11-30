/** One MJML component's attribute contract, as MJML declares it. */
export interface ComponentSpec {
  /** Whether the tag's content is raw HTML/text rather than child components (mj-text, mj-button...). */
  endingTag: boolean;
  /** Attribute name → MJML type ('color', 'unit(px,%){1,4}', 'enum(a,b)', 'string'...). */
  allowedAttributes: Record<string, string>;
  /** MJML's own defaults, used to complete partial shorthands such as `inner-padding`. */
  defaultAttributes?: Record<string, string>;
}

/** A color token: one value, or a light value with a dark-mode twin. */
export type ThemeColor = string | { light: string; dark?: string };

export interface ThemeInput {
  /** `colors.primary` makes `bg-primary`, `text-primary`, `border-primary`... */
  colors?: Record<string, ThemeColor>;
  /** `fonts.brand` makes `font-brand`. */
  fonts?: Record<string, string>;
  /** `fontSizes.title` makes `text-title`; a tuple also sets its line height. */
  fontSizes?: Record<string, string | [size: string, lineHeight: string]>;
  /** `spacing.gutter` makes `p-gutter`, `m-gutter`, `w-gutter`... */
  spacing?: Record<string, string>;
  /** `radius.card` makes `rounded-card`. */
  radius?: Record<string, string>;
}

export interface LightningCssLike {
  transform(options: {
    filename: string;
    code: Uint8Array;
    minify?: boolean;
    targets?: Record<string, number>;
    errorRecovery?: boolean;
  }): { code: Uint8Array };
}

export interface StylesheetResult {
  path: string;
  base: string;
  content: string;
}

export interface ModuleResult {
  path: string;
  base: string;
  module: unknown;
}

export type LoadStylesheet = (id: string, base: string) => Promise<StylesheetResult>;
export type LoadModule = (id: string, base: string, hint: 'plugin' | 'config') => Promise<ModuleResult>;

export interface MjmlTailwindOptions {
  theme?: ThemeInput;
  /** Extra CSS appended to the Tailwind input: `@theme`, `@utility`, `@custom-variant`, `@plugin`... */
  css?: string;
  /** Give theme colors that declare a dark value their `--dark` twin automatically. Default true. */
  autoDark?: boolean;
  /** Variants that mean MJML's mobile breakpoint (480px). Default ['mobile', 'max-sm']. */
  mobileVariants?: string[];
  /** 'tailwind' (default) keeps the full Tailwind palette; 'none' keeps only your theme colors. */
  palette?: 'tailwind' | 'none';
  /** What happens to styles MJML attributes can't express. Default 'fallback' (head <mj-style>, info). */
  onUnsupported?: 'fallback' | 'warn' | 'error';
  /** Allowed attributes of custom mj-* components registered with MJML. */
  components?: Record<string, ComponentSpec>;
  /** Shown in diagnostics. */
  filename?: string;
  /** Directory that @import/@plugin in `css` resolve against. Node entry only. */
  base?: string;
  /** lightningcss's (or lightningcss-wasm's) `transform`. The Node entry supplies the native one. */
  lightningcss?: LightningCssLike;
  /** Loads `@import`ed stylesheets, including Tailwind's own. The Node entry reads them from disk. */
  loadStylesheet?: LoadStylesheet;
  /** Loads `@plugin`/`@config` modules. The Node entry imports them. */
  loadModule?: LoadModule;
  /**
   * Tailwind's `theme.css` and `utilities.css`, for hosts with no `loadStylesheet`. The portable
   * bundle supplies the copies it was built with.
   */
  tailwindStylesheets?: { theme: string; utilities: string };
}

export type DiagnosticCode =
  | 'unknown-class'
  | 'dynamic-class'
  | 'unsupported-on-tag'
  | 'head-style-fallback'
  | 'class-overrides-attribute'
  | 'unfolded-calc'
  | 'invalid-source';

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: DiagnosticCode;
  message: string;
  /** The tag the class sits on: 'mj-button', or 'p' for HTML inside an ending tag. */
  tag: string;
  line: number;
  column: number;
  className?: string;
  filename?: string;
}

export interface TransformResult {
  /** Plain MJML 6, with every `class` rewritten. */
  mjml: string;
  diagnostics: Diagnostic[];
}

/** A lowered CSS declaration: email-safe value (hex/rgba, px, no var() or calc()). */
export interface Declaration {
  prop: string;
  value: string;
  important: boolean;
}

/**
 * One class list's declarations after lowering and before attribute mapping, by context: what
 * `transform` turns into attributes and head rules.
 */
export interface LoweredClasses {
  base: Declaration[];
  /** From explicit dark: classes. */
  dark: Declaration[];
  /** Theme colors' automatic dark twins. */
  autoDark: Declaration[];
  /** From mobile: and max-sm: classes. */
  mobile: Declaration[];
  /** Everything else (hover:, sm:...): Tailwind's selector and media, with lowered declarations. */
  head: { selector: string; media: string[]; supports: string[]; declarations: Declaration[] }[];
  /** Classes Tailwind generated nothing for. */
  unknown: string[];
}

export interface MjmlTailwind {
  transform(source: string, options?: { filename?: string }): Promise<TransformResult>;
  /** The lowered declarations for one element's classes (`'p-4 hover:bg-red-500'`). */
  lower(classes: string): LoweredClasses;
  /** CSS for VS Code's Tailwind extension: Tailwind, your theme and the mobile variants. */
  themeCss(): string;
}
