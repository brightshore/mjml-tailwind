# mjml-tailwind

## 0.2.0

### Minor Changes

- Add `mjml-tailwind serve`: a long-lived process that compiles the Tailwind design once and answers newline-delimited JSON requests on stdin, so apps in other languages (such as .NET) can rewrite and render templates for about a millisecond each instead of starting the CLI per template. The protocol (ready line, request and response shapes, error codes and shutdown) is documented in the README's CLI section.

### Patch Changes

- Ship `THIRD_PARTY_NOTICES.md` in the package, with the license notices for the third-party code it bundles: Tailwind CSS in the portable builds (`mjml-tailwind/portable` and `mjml-tailwind/portable/iife`), and the tables generated from MJML and `color-name`.

## 0.1.0

### 🚀 Enhancements

- First release: write MJML 6 emails with Tailwind CSS v4 classes, compiled at build time into native MJML attributes.
  
  - `class` on `mj-*` tags becomes the attributes each MJML 6 component allows, with Tailwind's meaning for padding (`p-*` on a button is its inner padding, `m-*` the space around a block), `mx-auto` as `align="center"`, and backgrounds on leaf blocks as their container background.
  - `dark:` maps to MJML 6's `--dark` attributes, and theme colors with a dark value get their dark twin automatically. `mobile:` and `max-sm:` map to `--responsive` attributes at MJML's 480px breakpoint.
  - Arbitrary values and properties, opacity modifiers, the `!` modifier, `@theme`, `@utility`, `@custom-variant` and plugins all work.
  - What attributes can't express (`hover:`, `focus:`, other breakpoints, `@supports` variants, shadows) becomes head `<mj-style>` rules aimed at each component's inner element.
  - `class` on HTML inside `mj-text`, `mj-button`, `mj-table` and `mj-raw` is inlined into `style`.
  - Everything else in the template, including `{{ }}` and `{{#each}}` markers, passes through byte for byte. Diagnostics name the tag, line and column.
  - Entry points for Node, a portable core with no Node APIs, and a self-contained bundle that runs in any JavaScript engine without Node, such as an embedded V8 or a browser. A CLI rewrites templates, renders HTML and writes a theme file for editor completions.
  - Conformity with React Email and Maizzle is checked by ported test cases and a differential report against React Email.
