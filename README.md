# mjml-tailwind

Write MJML emails with Tailwind CSS classes: compiled to native MJML attributes, with arbitrary values, dark mode and mobile variants.

```html
<mj-button href="{{ url }}" class="bg-brand text-white font-bold rounded-full px-8 py-3 hover:bg-brand/90 mobile:w-full">
  Track parcel
</mj-button>
```

becomes plain MJML that any MJML 6 compiler accepts:

```html
<mj-button href="{{ url }}" inner-padding="12px 32px" background-color="#0a7c5c" border-radius="9999px"
  color="#ffffff" font-weight="700" background-color--dark="#34d399" width--responsive="100%" css-class="mjtw-1">
  Track parcel
</mj-button>
```

The rewrite runs once, when a template is compiled, never per send. Tailwind v4 itself compiles the classes, so arbitrary values, opacity modifiers, `!important`, `@theme`, `@utility` and plugins all work as they do on the web. The result is lowered to what email clients understand: hex and rgba colors, px, and no `var()`, `calc()` or `oklch()`.

> **MJML 6 is in alpha.** This package targets `mjml@6.0.0-alpha.1`, pinned exactly, because it relies on MJML 6's `--dark` and `--responsive` attributes. It will follow MJML 6 to its stable release; expect attribute changes until then.

## Install

```sh
npm install mjml-tailwind tailwindcss mjml@6.0.0-alpha.1
```

`tailwindcss` (v4) is a peer dependency, so your app, your plugins and your editor all use the same Tailwind. `mjml` is only needed to render HTML. The rewrite itself never loads it.

## Usage

```ts
import mjml2html from 'mjml';
import { assertNoErrors, createMjmlTailwind } from 'mjml-tailwind';

const tw = await createMjmlTailwind({
  theme: {
    colors: {
      brand: { light: '#0a7c5c', dark: '#34d399' }, // gets a dark twin automatically
      ink: '#111827',
    },
    fonts: { body: '"Helvetica Neue", Arial, sans-serif' },
  },
});

const result = assertNoErrors(await tw.transform(source, { filename: 'welcome.mjml' }));
const { html } = await mjml2html(result.mjml);
```

`createMjmlTailwind` compiles your Tailwind design once (about 20 ms). Each `transform` after that takes about a millisecond. For a single template, `tailwindToMjml(source, options)` does both steps.

`transform` never throws on template problems. It returns `{ mjml, diagnostics }`, and `assertNoErrors` throws a `MjmlTailwindError` listing every error.

### Options

| Option | Default | |
|---|---|---|
| `theme` | — | `colors`, `fonts`, `fontSizes`, `spacing`, `radius`. Each entry becomes a Tailwind token (`bg-brand`, `font-body`, `text-title`, `p-gutter`, `rounded-card`). A color can be `{ light, dark }`. |
| `css` | — | Extra Tailwind CSS: `@theme`, `@utility`, `@custom-variant`, `@plugin "./my-plugin.js"`, `@import`. |
| `base` | `process.cwd()` | Directory that `@import` and `@plugin` in `css` resolve against. |
| `autoDark` | `true` | Give theme colors that declare a `dark` value their `--dark` twin automatically. |
| `mobileVariants` | `['mobile', 'max-sm']` | Variants that mean MJML's mobile breakpoint (480px). |
| `palette` | `'tailwind'` | `'none'` drops Tailwind's palette, leaving only your theme colors. |
| `onUnsupported` | `'fallback'` | How head-style fallbacks are reported: `'fallback'` (info), `'warn'` or `'error'`. |
| `components` | — | Allowed attributes of custom components you registered with MJML. |
| `filename` | — | Shown in diagnostics. |

### Diagnostics

Each diagnostic has `severity`, `code`, `message`, `tag`, `line`, `column` and, where it applies, `className` and `filename`. `formatDiagnostic(d)` prints `file:line:col severity code message`.

| Code | Severity | When |
|---|---|---|
| `unknown-class` | error | Tailwind generates nothing for the class (often a typo). |
| `dynamic-class` | error | `{{ }}` or another template marker inside `class`. Classes must be known at compile time. Choose between whole static `class` attributes instead. |
| `unsupported-on-tag` | error | The tag has nothing to style (`mj-title`, `mj-class`...), or the style has no attribute there and the tag can't take a head rule (`mj-raw`). |
| `head-style-fallback` | info | A style went into a head `<mj-style>` rule rather than an attribute. See below. |
| `class-overrides-attribute` | warning | A class set an attribute the author also wrote. The class wins. |
| `unfolded-calc` | warning | The class leaves a `calc()` that can't be folded to one length; clients without `calc()` support drop the declaration. |
| `invalid-source` | error | No `<mjml>` root to add head styles to. |

## How classes become attributes

Each `mj-*` tag's classes become the attributes in that component's own MJML `allowedAttributes`. A small alias table covers the places where Tailwind and MJML mean different things.

| Tailwind | On | MJML attribute |
|---|---|---|
| `p-*`, `px-*`, `pt-*`... | `mj-button` | `inner-padding`: the space inside the button |
| `p-*` | sections, columns, wrappers, hero | `padding` (or `padding-top`... when only some sides are set) |
| `m-*`, `mx-*`, `mt-*`... | leaf blocks (text, button, image, divider, table...) | `padding`: MJML's space around the block |
| `mx-auto`, `ml-auto`, `mr-auto` | leaf blocks | `align="center"`, `"right"`, `"left"` |
| `bg-*` | buttons, sections, columns, body | `background-color` |
| `bg-*` | other leaf blocks | `container-background-color` |
| `bg-[url(...)]` | sections, wrappers, hero | `background-url` |
| `text-left/center/right` | text, image, divider | `align` (`text-align` where MJML has it, as on buttons and sections) |
| `rounded-*` | | `border-radius` (`container-border-radius` on text and other leaf blocks) |
| `border`, `border-t`, `border-*` colors | | `border`, `border-top`... as `1px solid #e5e7eb` |
| `border-*` | `mj-divider` | `border-width`, `border-style`, `border-color` |
| `leading-*` | | `line-height`. A unitless value becomes a percentage (`1.5` → `150%`). |
| `text-*`, `font-*`, `tracking-*`, `uppercase`, `underline`, `w-*`, `h-*`, `align-*` | | `color`, `font-size`, `font-family`, `font-weight`, `font-style`, `letter-spacing`, `text-transform`, `text-decoration`, `width`, `height`, `vertical-align` |

A `calc()` whose terms can't be folded into one length, such as `w-[calc(100%_-_1rem)]` (a percentage and a length), is kept as written, as React Email keeps it, and goes where the property would go. Outlook and some other clients ignore `calc()`, so the declaration is dropped there; the class gets an `unfolded-calc` warning naming it.

Every value is checked against the attribute's MJML type before it is written, so the output always passes `validationLevel: 'strict'`. A value that doesn't fit falls back to a head rule.

When two classes set the same property, the later rule in Tailwind's own CSS order wins, as in a browser. An `!important` class (`!font-bold` or `font-bold!`) beats both.

### Dark mode

- **`dark:` maps to MJML 6's `--dark` attributes:** `dark:bg-gray-900` becomes `background-color--dark`. When a `--dark` attribute is written, `support-dark-mode="true"` is added to `<mjml>`, as MJML 6 requires.
- **Automatic dark mode is on by default.** A theme color declared as `{ light, dark }` gets its `--dark` twin wherever it is used, opacity modifiers included (`bg-brand/50`). An explicit `dark:` class wins over the automatic twin. Palette colors (`bg-red-500`) and single-value theme colors stay single unless you write `dark:`.
- **A dark style MJML has no `--dark` attribute for** (`dark:font-bold`) goes into a head rule inside `@media (prefers-color-scheme: dark)`.

### Phones

- **`mobile:` and `max-sm:` both mean MJML's mobile breakpoint, 480px,** and map to the `--responsive` attributes: `mobile:text-center`, `max-sm:px-4`, `mobile:mx-auto`, `mobile:w-full`.
- **Partial shorthands are completed from the desktop value.** For example, `max-sm:px-4` keeps the button's desktop vertical padding.
- **`sm:` means 480px and up,** MJML's desktop view. Tailwind's `--breakpoint-sm` is set to 480px, so `sm:` and `max-sm:` meet exactly at MJML's breakpoint.
- **A custom `<mj-breakpoint>`** moves MJML's `--responsive` rules but not these variants, which stay at 480px.

### What attributes can't express

Some styles have no MJML attribute: `hover:`, `focus:` and other pseudo-classes, `sm:` and other breakpoints, dark plus mobile together, and properties such as `box-shadow`, `opacity` or `[mso-line-height-rule:exactly]`. These become head rules, as React Email moves rules it can't inline into a `<style>` tag:

- The tag gets a generated class through `css-class` (`mjtw-1`, `mjtw-2`... per template, merged with any `css-class` you wrote).
- Each rule targets the element that shows the style, not MJML's outer table cell, whose styles MJML's own inline styles would override:

  | Component | Selector |
  |---|---|
  | text, spacer | `.mjtw-1 > div` |
  | button | `.mjtw-1 a` (`p` without an `href`) |
  | image | `.mjtw-1 img` |
  | table, divider | `.mjtw-1 > table` |
  | everything else | `.mjtw-1` |

- Variant rules go into `<mj-style>` with `!important`. Base styles go into `<mj-style inline="inline">`, so MJML inlines them onto that element.

### HTML inside text, buttons, tables and raw blocks

`class` on HTML inside `mj-text`, `mj-button`, `mj-table`, `mj-raw` and the other content components is inlined into `style`, as React Email does:

```html
<mj-text><p class="m-0 text-gray-500">Hi {{ name }}</p></mj-text>
<!-- becomes -->
<mj-text><p style="margin: 0; color: #6a7282">Hi {{ name }}</p></mj-text>
```

- An existing `style` attribute is kept after the generated one, so it still wins.
- Variants (`hover:`, `dark:`, `sm:`...) become head rules on a generated class.
- Content of `mj-style`, `mj-title`, `<style>` and `<script>` is never touched.

### What is never touched

The rewrite changes only what the classes require:

- the `class` attribute itself, replaced by MJML attributes or `style`;
- an MJML attribute you also wrote, when a class sets it (`class-overrides-attribute` warns you);
- an existing `style` or `css-class`, which gets the generated text added, with your own text kept as written;
- head styles in `<mj-head>`, and `support-dark-mode` on `<mjml>`.

Everything else passes through byte for byte: text, comments, unrelated attributes, whitespace, and template markers such as `{{ }}`, `{{#each}}`, `{% %}` and `<mj-raw>{{#if}}</mj-raw>`, including markers inside attributes the rewrite touches. There is no HTML parser re-serializing your markup.

## Supported and not supported

| Supported | Not supported |
|---|---|
| All of Tailwind v4's utilities, the full palette and your theme | `group-*` and `peer-*` (there is no group element to hover in email) |
| Arbitrary values (`p-[13px]`, `bg-[#0a7c5c]`, `text-[15px]/[22px]`) and arbitrary properties (`[mso-line-height-rule:exactly]`) | `{{ }}` inside `class` |
| Opacity modifiers (`bg-black/50` → `rgba(0, 0, 0, 0.5)`) | Gradients as attributes: they fall back to head rules, and email support for them is poor |
| `!important` (`!font-bold`, `font-bold!`) | `class` on `mj-class` / `mj-all` inside `mj-attributes` |
| `@theme`, `@utility`, `@custom-variant`, `@plugin`, `@import` | Tailwind v3 and JavaScript configs other than through `@config` |
| `dark:`, `mobile:`, `max-sm:`, `sm:`/`md:`..., `hover:`, `focus:` and other variants | |
| Custom MJML components (register their attributes with `components`) | |

## CLI

```sh
npx mjml-tailwind welcome.mjml > welcome.out.mjml
npx mjml-tailwind welcome.mjml --html -o welcome.html
npx mjml-tailwind welcome.mjml --config mjml-tailwind.config.json
npx mjml-tailwind theme --config mjml-tailwind.config.json > mjml-theme.css
```

- The config file (`.json`, `.js` or `.mjs`) takes the same options as the API. `@plugin` and `@import` paths in it resolve from the config file's folder.
- Diagnostics go to stderr. The exit code is 1 on any error, or on any warning with `--strict`.

### Serving many templates: `mjml-tailwind serve`

Each one-off CLI call starts Node and compiles the Tailwind design again, about 60 ms per template (230 ms with `--html`). `mjml-tailwind serve` does that once and then answers requests over stdin and stdout for about 1 ms each (2 to 4 ms with HTML), so an app in another language (.NET, Python, Go...) can start it once and stream templates to it.

```sh
npx mjml-tailwind serve --config mjml-tailwind.config.json [--no-auto-dark] [--strict]
```

It takes `-c/--config`, `--no-auto-dark` and `--strict`, as the one-off CLI does, and keeps one compiled design for its lifetime. To serve several configs, start one process per config.

**From .NET,** the [`MjmlTailwind` NuGet package](dotnet/README.md) hosts `serve` for you. It handles restarts, pipelining, cancellation and a result cache, falls back to the one-off CLI if you enable it, and supports Native AOT.

#### Protocol 1

This section is the contract hosts code against. A change to anything in it raises `protocol` in the ready line.

**Framing.** Both directions are newline-delimited JSON: one UTF-8 JSON object per line, ended by `\n`. A `\r` before the `\n` is ignored. A request line that is empty or only whitespace gets no response. A last line without `\n` before stdin closes is still read.

**Ready line.** The first line on stdout, written once the design has compiled:

```json
{"ready":true,"version":"0.2.0","protocol":1,"maxRequestBytes":8388608}
```

`version` is the package version and `maxRequestBytes` the size limit below. Wait for this line before sending. If the arguments or the config are bad, the process exits 1 with the reason on stderr and never writes it. Ignore fields you don't know, here and in responses: later versions may add some.

**Requests,** one JSON object per line on stdin:

| Field | | |
|---|---|---|
| `id` | required | A string or a number, echoed back on the response. It isn't checked for uniqueness. A number is echoed as JSON re-serializes it (`1.0` comes back as `1`, integers beyond 2^53 lose precision), so prefer strings or safe integers. |
| `source` | required | The MJML template, as a string. |
| `filename` | optional | A string. It goes on each diagnostic's `filename`, and is the path `mj-include` resolves from when rendering. Absent, diagnostics have no `filename`. |
| `html` | optional | A boolean. `true` renders the result to HTML with `mjml`, like `--html`. |

Any other field makes the request invalid.

**Maximum line size.** A request line may be at most `maxRequestBytes` bytes (8 MiB, 8,388,608), counted in UTF-8 and excluding the `\n`. A longer line gets one `request-too-large` response with `id: null`, sent as soon as the limit is crossed, and the rest of the line is discarded as it arrives; it is never held in memory.

**Responses,** exactly one JSON object per line on stdout for each non-blank request line:

| Field | |
|---|---|
| `id` | The request's `id`. `null` when it couldn't be read: invalid JSON, a line too large, not an object, or `id` missing or not a string or number. When `id` is valid but another field isn't, the error response carries it. |
| `ok` | `true` when there is no `error` diagnostic (and, with `--strict`, no `warning` diagnostic either), the rule the CLI's exit code follows. Always `false` on an error response. |
| `mjml` | The rewritten MJML. Present on every response that isn't an error response, unless `html` is. |
| `html` | The rendered HTML. Present only when the request had `"html": true` and `ok` is `true`. A request with `"html": true` that isn't `ok` isn't rendered and gets `mjml` instead, as the CLI renders nothing when it would exit 1. |
| `diagnostics` | Always present: an array of the objects `transform` returns, with `severity` (`error`, `warning` or `info`), `code`, `message`, `tag`, `line`, `column` and, where they apply, `className` and `filename` (see [Diagnostics](#diagnostics)). |
| `error` | Present only on an error response: `{ "code", "message" }`. |

**Error responses** are `{"id", "ok": false, "error": {"code", "message"}, "diagnostics"}`, with no `mjml` or `html`. Codes are stable; messages are for people and may change.

| `error.code` | When | `diagnostics` |
|---|---|---|
| `invalid-json` | The line isn't valid JSON. | `[]` |
| `invalid-request` | Not a JSON object, an unknown field, or `id`, `source`, `filename` or `html` missing or of the wrong type. | `[]` |
| `request-too-large` | The line is over `maxRequestBytes`. | `[]` |
| `transform-failed` | The rewrite threw (a bug: template problems are diagnostics, not errors). | `[]` |
| `mjml-missing` | `"html": true`, but the `mjml` package isn't installed. | The template's diagnostics. |
| `render-failed` | `mjml` rejected the rewritten template (it renders with `validationLevel: 'strict'`). | The template's diagnostics. |

An error response never stops the process.

```text
→ {"id":1,"source":"<mjml><mj-body><mj-section class=\"bg-brand\"><mj-column/></mj-section></mj-body></mjml>"}
← {"id":1,"ok":true,"mjml":"<mjml support-dark-mode=\"true\"><mj-body><mj-section background-color=\"#0a7c5c\" background-color--dark=\"#34d399\"><mj-column/></mj-section></mj-body></mjml>","diagnostics":[]}
→ {"id":2,"source":"<mjml><mj-body><mj-text class=\"text-nope\">x</mj-text></mj-body></mjml>"}
← {"id":2,"ok":false,"mjml":"<mjml><mj-body><mj-text>x</mj-text></mj-body></mjml>","diagnostics":[{"severity":"error","code":"unknown-class",...}]}
→ {"id":3,"source":
← {"id":null,"ok":false,"error":{"code":"invalid-json","message":"..."},"diagnostics":[]}
```

**Ordering.** Requests are handled one at a time, and responses always come back in the order the request lines were received, error responses included. So a response with `id: null` belongs to the oldest request still unanswered. You may send many requests without waiting for responses. Each response is written as one whole line, so a slow render never mixes into another response. One process uses one CPU core: for throughput, run several and spread requests across them.

**Stdout carries the protocol only.** Everything else, including mjml's warnings and anything a config file or plugin prints, goes to stderr. Read stderr (into your logs, say) rather than leaving its pipe unread, or a chatty process can block on it.

**Backpressure.** The process stops reading stdin while 64 requests, or more than 16 MiB of requests, are waiting to be answered, and stops answering while stdout isn't being read. A single request of any size up to the line limit is always accepted.

**Stdin close.** Closing stdin is the normal way to stop: the process answers every request line it has read, including a last line without `\n`, then exits 0.

**SIGTERM** (or SIGINT). The process stops reading at once, drops the requests it hasn't answered, including one in progress, and exits 0. Responses already written get up to half a second to flush. If they don't flush in that time, the last line may be cut off: discard a final line that has no `\n`.

**Exit codes.** `0` after stdin closes or on SIGTERM/SIGINT. `1` when it can't start (no ready line was written) or when writing to stdout fails because the host stopped reading.

**When the process exits,** for any reason, a request it hasn't answered never will be. Fail every pending request then, and any sent afterwards, rather than waiting on them. Restart the process if you need it again.

## Editor completions

Tailwind's VS Code extension can complete classes in `.mjml` files. Write your theme out as a CSS file:

```sh
npx mjml-tailwind theme --config mjml-tailwind.config.json > mjml-theme.css
```

(or call `tw.themeCss()`), then point the extension at it in `.vscode/settings.json`:

```json
{
  "files.associations": { "*.mjml": "html" },
  "tailwindCSS.includeLanguages": { "mjml": "html" },
  "tailwindCSS.experimental.configFile": "mjml-theme.css"
}
```

## Running without Node

The core uses no Node APIs, so it runs in any JavaScript engine without Node, such as an embedded V8 or a browser. Two builds are provided:

- **`mjml-tailwind/core`** is the core on its own. You pass `lightningcss` (the native module, or an initialized `lightningcss-wasm`), plus `loadStylesheet` or `tailwindStylesheets` for Tailwind's `theme.css` and `utilities.css`.
- **`mjml-tailwind/portable`** (ES module) and **`mjml-tailwind/portable/iife`** (a classic script defining `MjmlTailwind`) are self-contained.
  - Tailwind and its stylesheets are bundled in.
  - The bundle has small fallbacks for `TextEncoder`, `TextDecoder`, `queueMicrotask`, `structuredClone` and `crypto.getRandomValues`, installed only when the engine lacks them.
  - You pass an initialized lightningcss-wasm:

```js
import init, { transform } from 'lightningcss-wasm';
import { createMjmlTailwind } from 'mjml-tailwind/portable';

await init(Promise.resolve(wasmBytes)); // the bytes of lightningcss-wasm/lightningcss_node.wasm
const tw = await createMjmlTailwind({ lightningcss: { transform }, theme });
const { mjml } = await tw.transform(source);
```

The test suite runs the IIFE build and lightningcss-wasm in a bare V8 context, which has no `process`, `require`, `Buffer` or `TextEncoder`. It checks that the output is byte-for-byte what the Node entry produces.

## Compared with Maizzle and React Email

All three compile Tailwind v4 classes and lower the result to email-safe CSS. The difference is where the styles end up.

| | mjml-tailwind | Maizzle | React Email `<Tailwind>` |
|---|---|---|---|
| Templates | MJML | HTML (Vue SFC components) | React (JSX) |
| Base styles become | **MJML attributes**, so MJML builds Outlook-safe tables with them | Inline `style` | Inline `style` |
| `hover:`, breakpoints | Head `<mj-style>` on the inner element | `<style>` in the head | `<style>` in the head |
| Dark mode | `dark:` → MJML 6 `--dark` attributes, plus automatic dark twins for theme colors | `dark:` media rules | `dark:` media rules |
| Mobile | `mobile:`/`max-sm:` → MJML 6 `--responsive` attributes | Media rules | Media rules |
| Arbitrary values, `!`, opacity, `@theme`, plugins | Yes | Yes | Yes |
| Compile-time errors per tag and line | Yes | No | No |

The CSS lowering follows the same steps as both projects: resolving `var()` from `:root` and `@property`, folding `calc()`, converting modern colors, flattening nesting, and re-quoting font families.

### Conformity

The lowering is tested against both projects in three layers:

1. **Ported test cases.** React Email's CSS specs (variable resolution, `calc()`, declaration sanitizing, downleveling for email clients, rule extraction) and Maizzle's `resolveProps`, `tailwindcss`, `shorthandCss`, `sixHex`, `quoteFontFamilies` and `pruneVars` tests run against our lowering, in `test/conformity/`. Cases that only make sense for React or Vue are skipped, and each skip names its reason.
2. **A differential test against React Email.** Every class in React Email's Tailwind fixtures, plus arbitrary values and properties, opacity modifiers, `!`, `dark:`, `hover:`, `sm:` and `max-sm:`, goes through both React Email and mjml-tailwind. The two outputs are compared declaration by declaration. Each row is one of:
   - **agrees**;
   - **differs deliberately**, matching under a documented rule (hex instead of `rgb()`, px instead of rem...);
   - **unexpected**, which fails the test.

   The table is checked in at [`docs/conformity-react-email.md`](docs/conformity-react-email.md), and the test fails if it goes stale (`npm run gen:conformity` refreshes it).

   At react-email 6.11.17 and tailwindcss 4.3.5 it compares 653 class lists in 658 rows:

   | Verdict | Rows | What it covers |
   |---|---|---|
   | agree | 254 | |
   | differ deliberately | 404 | Almost all under one of 29 documented rules. |
   | unexpected | 0 | |

   Thirteen rows are per-class exceptions:
   - container queries and `starting:`, which email can't use and which are reported as warnings;
   - bare gradients with no color stops;
   - classes that compose through Tailwind's custom properties, such as `leading-7 text-xl`;
   - the `container` breakpoint;
   - two equivalent values.
3. **The MJML attribute mapping** has no counterpart in either project, so it is covered by this package's own tests and the rendered examples.

Upstream sources and their licenses are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Developing

```sh
npm install
npm run build          # dist/: Node entry, core, CLI, portable ESM and IIFE
npm test               # needs a build first: the CLI and portable tests use dist/
npm run lint
npm run gen:attributes # after upgrading mjml: refresh the component attribute table
npm run gen:examples   # after a change to the output: refresh examples/*.out.mjml and *.html
```

`examples/` holds a button, a card and a list with `{{#each}}` markers, with their rewritten MJML and rendered HTML checked in. A change to the output shows up in review as a diff.

## Releasing

Releases are made by [shiprig](https://rigsmith.dev/shiprig/) through `.github/workflows/release.yml`, from changesets. One release ships three packages at one version: `mjml-tailwind` on npm, and `MjmlTailwind` and `MjmlTailwind.DependencyInjection` (in [`dotnet/`](dotnet/README.md)) on NuGet. They are a `fixed` group in `.changeset/config.json`, so a changeset that names any of them releases all three.

1. **Add a changeset** with [changerig](https://rigsmith.dev/changerig/) in the pull request that makes the change:

   ```sh
   npx @rigsmith/changerig add -t fix -p mjml-tailwind -m "What changed, for the changelog"
   ```

   - `-t fix` makes a patch release, `-t feat` a minor one, and `-t feat!` a breaking one.
   - `-p` names the package the change is in, which decides whose changelog gets the entry: `mjml-tailwind`, or `MjmlTailwind` for a change to the .NET client.
   - Run it with no flags to be asked instead.
   - `npx @rigsmith/changerig status --verbose` shows the pending release.
2. **Merge the pull request.** The release workflow opens or updates a version PR (`chore: release x.y.z`). That PR sets the version in `package.json` and `dotnet/Directory.Build.props`, and writes `CHANGELOG.md` and the .NET packages' changelogs.
3. **Merge the version PR.** The workflow then:
   - packs `MjmlTailwind` and `MjmlTailwind.DependencyInjection` at that version and pushes them to nuget.org;
   - publishes `mjml-tailwind` to the public npm registry;
   - pushes the tags: `vX.Y.Z`, and `<package>@X.Y.Z` for each package;
   - creates the GitHub release `mjml-tailwind X.Y.Z`, with each package's changelog entry.

shiprig publishes one package at a time and stops at the first failure, before any tag is pushed. To retry, run the Release workflow by hand on `main` (**Run workflow**): what is already on npm or NuGet is skipped, and the rest goes out, then the tags and the release. Merging a fix doesn't retry by itself: the action publishes only on the version PR's merge or a run started by hand. Retry before merging anything with a changeset: once a release is pending again, the run only updates the version PR, and the next release goes out at a new version instead.

Both registries use trusted publishing (OIDC) from `release.yml`, on a GitHub-hosted runner, so there are no tokens to store or rotate. npm trusts that workflow file, and so does nuget.org's policy, so keep its name.

- **npm** publishes with provenance.
- **NuGet:** the `NuGet/login` step exchanges the job's OIDC token for an API key that lasts an hour, and shiprig reads it from `NUGET_API_KEY` (`dotnet.auth` in `.changeset/config.json`). It pushes to `dotnet.packageSource`, nuget.org's v3 feed URL: without it shiprig passes `--source nuget`, a source name the runner's NuGet configuration doesn't define. The step runs only on `main` with no release pending: while one is pending, the run only updates the version PR. Nothing pending doesn't always mean something to publish, so a failed login fails the run only when `shiprig publish-plan` lists a package to publish or tag, with an error saying to fix the trusted publishing setup. The run stops before the action starts, so nothing is published. Then fix the setup and retry as above. Even without that check, shiprig refuses an empty key at the first NuGet package, which it publishes before npm.
- `NuGet/login` and `rigsmith/shiprig-action` are pinned to commits, since they handle the publishing credentials. To update one, pin the commit of its newer release tag.
- The .NET SDK comes from the root `global.json`, which also covers `dotnet/`. shiprig packs from the repository root, so the pin has to be there: without it, the runner's newest SDK would build the packages.

**Setting up NuGet publishing (once, before the first NuGet release):**

1. On nuget.org, signed in, open **Trusted Publishing** from the account menu and add a policy:
   - **Policy owner:** the account or organization that will own the packages.
   - **Repository Owner** `brightshore`, **Repository** `mjml-tailwind`, **Workflow File** `release.yml` (the file name only), **Environment** left empty.
   - **Scopes:** limit the policy to the package IDs `MjmlTailwind` and `MjmlTailwind.DependencyInjection` (if the form takes one pattern, `MjmlTailwind*` is the narrowest that covers both). Allow pushing new packages for the first release, which creates both IDs. Once 0.2.0 is on nuget.org, change the policy to new versions only.
2. In the repository's settings, under **Secrets and variables → Actions**, add the secret `NUGET_USER`: the nuget.org user name (profile name, not the email) of the account that created the policy.

**The first release.** npm can only set up trusted publishing on a package that already exists, and a new trusted publisher has to make its first OIDC publish within 2 days. So, shortly before merging the first version PR, a maintainer:

1. Signs in with `npm login`. The account needs 2FA, and the GitHub setup needs npm 11.15.0 or later.
2. Runs:

   ```sh
   npx setup-npm-trusted-publish@2.3.1 mjml-tailwind --github.repo brightshore/mjml-tailwind --github.file release.yml --mfa publish
   ```

   This publishes a `0.0.0` placeholder and sets up the trusted publisher for `release.yml`. `--mfa publish` then requires 2FA for any publish by hand and disallows tokens; trusted publishing stays allowed.
3. Merges the version PR. The workflow then publishes 0.1.0 through trusted publishing.

After the placeholder, nothing is published by hand.

## License

MIT
