# Hosting mjml-tailwind from .NET: report

Date: 2026-12-01. Machine: Apple M5 Pro (18 cores, 48 GB), macOS arm64, .NET 10.0.15 (SDK 10.0.404),
Node 24.16.0, Bun 1.3.14, mjml-tailwind 0.1.0 at `608f7dd`, mjml 6.0.0-alpha.1.
How to rerun everything: [README.md](README.md). Raw numbers:
[results/2026-12-01-osx-arm64-m5pro.jsonl](results/2026-12-01-osx-arm64-m5pro.jsonl) and
[results/benchmarkdotnet.md](results/benchmarkdotnet.md).

## Recommendation

**Use a long-lived Node sidecar, and do the transform at build time where you can.**

1. **Build time first.** mjml-tailwind rejects dynamic classes (`dynamic-class`), so every template
   that ships with the app can be transformed when the app is built. An MSBuild task or `dotnet tool`
   that runs the CLI (or the sidecar, for many files) over `*.mjml` writes plain MJML into the build
   output. The deployed app then needs no Node, no native binaries and no JavaScript engine. Mjml.Net
   renders that MJML at runtime once it supports MJML 6. The CLI's 60 ms per template doesn't matter at
   build time.
2. **At runtime, for templates that arrive at runtime** (a CMS, user-edited templates), host
   mjml-tailwind in **one long-lived Node process per app** (pool it for throughput), spoken to over
   stdin/stdout with newline-delimited JSON. It is the fastest warm path measured (0.9 ms per
   template, BenchmarkDotNet 607 µs), the smallest in memory among the long-lived hosts (130–290 MB),
   byte-identical to the CLI on every case including `@plugin` configs, and works with Native AOT.
   The whole protocol is `js/sidecar-protocol.mjs` (about 60 lines) and `dotnet/Hosts/SidecarHost.cs`
   (about 150).
3. **When the server can't have Node**, ship the same sidecar as a single binary per platform from
   `bun build --compile` with lightningcss's **native** addon embedded (75 MB per RID). It measured
   within 25% of the Node sidecar and was byte-identical on every case it can run. Its limits: it
   runs on Bun (JavaScriptCore) rather than Node, and `@plugin`/`@config` in options don't load.

**Don't host it in-process with ClearScript V8, at least for now.** It works, and it works under
Native AOT, but lightningcss-wasm makes it cost about 1.2 GB resident per process (600 MB with V8
background work off, which halves its speed). It needs 30–59 MB of native V8 per platform, with no
Alpine/musl build. And it showed three stability problems this experiment couldn't fully explain
(see [ClearScript problems](#clearscript-problems)).

**Not viable:** Jint (no WebAssembly, so no lightningcss; 150–580 ms per template even with
lightningcss stubbed out), lightningcss through Wasmtime (its wasm is an N-API module: a .NET host
would have to emulate 46 N-API functions), and Jering.Javascript.NodeJS for an AOT host (it fails
under Native AOT; otherwise it is a fine ready-made sidecar, only slower to start).

### Before and after Mjml.Net supports MJML 6

- **Until then** the same sidecar can also render: the request takes `"html": true` and the sidecar
  calls `mjml` 6.0.0-alpha.1 in the same process. That is 1.9 ms per template warm and 460 templates
  per second per Node process. In-process V8 can render too: `mjml-browser@6.0.0-alpha.1` runs in a
  bare V8 context, with HTML identical to Node's `mjml`, when the host loads `cheerio/slim` as a
  global script and an `atob` shim.
- **After** that, the pipeline is transform in JS, render in .NET. Drop the render from the sidecar.
  Nothing else changes: the transform runs once per template (compile once, cache the MJML), so per-call
  latency stops mattering and deployment does. That favors build-time transformation even more,
  with the sidecar (or the Bun binary) only for runtime-authored templates.

```mermaid
graph LR
  subgraph Build["Build (Node on the build machine)"]
    T["*.mjml with Tailwind classes"] -->|mjml-tailwind CLI / sidecar| M["plain MJML 6"]
  end
  subgraph Runtime[".NET app"]
    M --> R["Mjml.Net (MJML 6) → HTML"]
    U["runtime-authored template"] -->|sidecar: Node, or Bun binary| M2["plain MJML 6"] --> R
  end
```

## What was compared

Each approach is a class behind one interface (`IMjmlTailwindHost`) in `dotnet/Hosts`, driven by
the same harness:

| Approach | What it is |
|---|---|
| **CLI per call** | `node dist/cli.mjs [--config] [--html]` per template, stdin in, stdout out. |
| **Node sidecar** | `js/sidecar.mjs`: one Node process, `createMjmlTailwind` once, newline-delimited JSON over stdin/stdout, requests multiplexed by id. `sidecar-pool4` is four of them, round-robin. |
| **Jering** | Jering.Javascript.NodeJS 7.0.0 invoking `js/jering-module.cjs` (Node as an HTTP server, module cached). `jering-pool4` uses its MultiProcess mode with four processes. |
| **ClearScript** | Microsoft.ClearScript.V8 7.5.1.1 in-process: `dist/portable.iife.js` + lightningcss-wasm (the wasm bytes from the lightningcss-wasm package) + `js/engine-glue.js`; `createMjmlTailwind` once per engine. With render: also `atob.js`, `cheerio/slim` and `mjml-browser` 6. `clearscript-pool4` is four engines, each in its own V8 isolate, rented through a channel. |
| **Bun binary (wasm)** | The sidecar compiled by `bun build --compile` with lightningcss-wasm embedded (`js/sidecar-bun.mjs`, 82 MB). |
| **Bun binary (native)** | The same with lightningcss's native addon embedded (`js/sidecar-bun-native.mjs`, 75 MB). |
| **Jint**, **Wasmtime** | Feasibility probes only (`Harness probe-jint`, `probe-wasmtime`). |

The corpus: the three `examples/` templates, the two snippets from `test/portable.test.ts`, a
larger `corpus/newsletter.mjml` (about 6 KB, loops, images, a table, social) and `corpus/plugin.mjml`,
each under three configs: `none`, `theme` (`examples/mjml-tailwind.config.json`, the custom theme with
light/dark colors) and `theme-plugin` (the theme plus `@plugin` loading `test/fixtures/plugin.mjs`).
That is 21 cases. 11 transform cleanly; the other 10 end in errors (unknown theme classes without
the theme, the dynamic-class snippet), so they test the diagnostics path. Performance runs use the
five templates that transform cleanly under `theme`.

## Output equality

Every host's output was compared byte for byte with `node dist/cli.mjs` for the same input and
config: the MJML on stdout, every diagnostic line on stderr (as `formatDiagnostic` prints it), the
error/success outcome, and with `--html` the rendered HTML.

| Host | Identical cases | Outputs compared | Mismatched | Not run |
|---|---|---|---|---|
| CLI per call (through .NET) | 21 / 21 | 32 | 0 | 0 |
| Node sidecar | 21 / 21 | 32 | 0 | 0 |
| Jering | 21 / 21 | 32 | 0 | 0 |
| ClearScript, transform + mjml-browser render | 14 / 21 | 19 | 0 | 7: `theme-plugin` |
| Bun binary (wasm) | 14 / 21 | 19 | 0 | 7: `theme-plugin` |
| Bun binary (native) | 14 / 21 | 19 | 0 | 7: `theme-plugin` |

- **No host produced a different byte anywhere it ran**, in MJML, diagnostics or HTML. The same
  verify passes from the Native AOT build for the CLI, sidecar, ClearScript and both Bun binaries.
- **`theme-plugin` can't run on the portable build** (ClearScript, both Bun binaries): it fails at
  start with `mjml-tailwind: no loadModule for @plugin "./plugin.mjs"`. `@plugin`, `@config` (and
  `@import` of files on disk) need the Node entry, or a host-provided `loadModule`/`loadStylesheet`.
  That is a real capability difference: a theme passed as JSON works everywhere; CSS plugins only
  with Node.
- mjml-browser in **Jint** also rendered all five templates to HTML identical to Node's `mjml`
  (from the CLI's MJML), so the render half has no WebAssembly dependency.

A bug found on the way, in this experiment's own code: the sidecar and the Jering module first
resolved a relative `base` in a config file against the working directory, instead of the config
file's folder as the CLI does. It passed by luck from one directory and failed from another. A
.NET package must copy the CLI's rule (`js/sidecar-protocol.mjs`, `loadOptions`).

## Results

Stopwatch harness (`dotnet/Harness`), JIT build, `theme` config, five templates. **Cold** is the
median of five fresh .NET processes, from the OS starting the process to the first transformed
`card.mjml` in hand, including .NET start-up, starting the host and compiling the Tailwind design.
**Warm** is 50 sequential rounds over the five templates after 10 rounds of warm-up. **Parallel**
is 8 concurrent callers for 10 s. **Memory** is resident set (RSS) of the .NET process plus its
children, sampled every 100 ms.

### Transform only

| Host | Cold (ms) | of which 1st transform | Warm median / p95 (ms) | 8 callers, 1 process (per s) | 8 callers, pool of 4 (per s) | RSS: idle → peak, 1 process | Peak RSS, pool of 4 |
|---|---|---|---|---|---|---|---|
| CLI per call | 114 | 68 | 59.5 / 69.6 | 50 | — | 55 → 261 MB¹ | — |
| **Node sidecar** | 124 | 14 | **0.94 / 2.35** | 936 | 2,900 | 130 → 288 MB | 665 MB |
| Jering | 236 | 13 | 1.19 / 2.63 | 953 | 3,249 | 158 → 323 MB | 739 MB |
| ClearScript | 281 | 132² | 2.12 / 4.35 | 614 | 2,112 | 1,263 → 1,310 MB | 1,690 MB |
| ClearScript, V8 background work off | — | — | 3.92 / 8.01 | — | 1,376 | 595 MB (warm) | 980 MB |
| Bun binary (wasm) | 160 | 27 | 4.12 / 10.44 | 335 | 233 | 461 → 3,394 MB | 8,052 MB |
| **Bun binary (native)** | 284 | 15 | 1.22 / 2.99 | 787 | 2,382 | 160 → 259 MB | 733 MB |

### Transform + MJML 6 render to HTML

| Host | Cold (ms) | Warm median / p95 (ms) | 8 callers, 1 process (per s) | 8 callers, pool of 4 (per s) | RSS: idle → peak, 1 process | Peak RSS, pool of 4 |
|---|---|---|---|---|---|---|
| CLI per call (`--html`) | 374 | 231.6 / 262.7 | 21 | — | 57 → 1,132 MB¹ | — |
| **Node sidecar** | 336 | **1.87 / 5.66** | 462 | 1,369 | 259 → 490 MB | 1,494 MB |
| Jering | 653 | 2.28 / 6.17 | 435 | 1,494 | 269 → 544 MB | 1,604 MB |
| ClearScript (mjml-browser) | 507 | 3.16 / 9.00 | 307 | 1,122 | 1,424 → 1,424 MB | 1,652 MB |
| ClearScript, V8 background work off | — | 4.33 / 12.45 | — | 765 | 625 MB (warm) | 952 MB |
| Bun binary (wasm) | 290 | 6.70 / 16.39 | 216 | 140 | 542 → 2,970 MB | 7,497 MB |
| **Bun binary (native)** | 325 | 2.12 / 5.96 | 428 | 1,276 | 197 → 377 MB | 1,079 MB |

¹ The CLI's peak is up to eight short-lived Node processes at once.
² ClearScript's first transform is slow (132 ms) because V8 is still compiling the 15 MB lightningcss
wasm module; that is also where its memory goes.

### Per-template latency (BenchmarkDotNet)

`card.mjml`, theme config, in-process toolchain, 3 warm-up + 15 measured iterations
([results/benchmarkdotnet.md](results/benchmarkdotnet.md)):

| Host | Transform | Transform + render | .NET allocated per call |
|---|---|---|---|
| Node sidecar | 607 µs | ≈1.40 ms³ | — |
| Jering | 673 µs | 1.49 ms | — |
| Bun binary (native) | 752 µs | 1.36 ms | 15.3 KB / 43.0 KB |
| ClearScript | 816 µs | 2.03 ms | 15.7 KB / 44.0 KB |

³ That run reached its 60 s cap during this last benchmark; its 13 measured iterations ranged 1.38–1.45 ms.

The 6 KB newsletter costs 2.3–2.9× the smallest template on every host (sidecar 2.22 ms vs
0.77 ms for `button.mjml`; ClearScript 3.98 vs 1.76 ms; per-case numbers are in the raw results).

### Native AOT

`dotnet publish -r osx-arm64 -p:PublishAot=true` of the harness with every host in it builds
(30.5 MB binary plus `ClearScriptV8.osx-arm64.dylib`), with trim/AOT warnings (IL2104/IL3053) from
ClearScript.Core, ClearScript.V8, Jering, Jint, Newtonsoft.Json and Microsoft.Extensions.DependencyInjection.
Run from the AOT binary:

| Host | Works under Native AOT? | Cold, transform (ms) | Cold, + render (ms) | Warm median / p95 |
|---|---|---|---|---|
| CLI per call | **Yes** | 62 | 208 | — |
| Node sidecar | **Yes** (source-generated JSON) | 58 | 200 | 0.90 / 2.19 ms |
| Bun binary (native) | **Yes** | 193 | 273 | — |
| ClearScript | **Yes in this harness**, with trim warnings from ClearScript | 192 | 265 | 1.45 / 3.35 ms |
| Jering | **No**: `Reflection-based serialization has been disabled`. With `JsonSerializerIsReflectionEnabledByDefault=true` it still fails: the trimmer removed what its own `InvocationError` type needs to deserialize. | — | — | — |
| Jint | Not tested for this pipeline (moot); the package has trim warnings. | | | |

ClearScript works under AOT here because the glue passes only strings and one `Uint8Array` across.
Exposing .NET objects to script is the reflection-heavy part that the warnings are about. AOT cold
starts are lower than JIT ones partly from faster .NET start-up (runtime-to-`Main` measured 11–25 ms
AOT against 27–38 ms JIT) and partly run-to-run variation: these were separate runs, after the main
one, on a quieter machine.

## What each needs to deploy

| | Node sidecar / CLI / Jering | Bun binary (native) | ClearScript |
|---|---|---|---|
| Runtime on the server | Node ≥ 22 (download 27–37 MB per platform; the macOS arm64 binary is 121 MB) | None | None |
| Native binaries per OS/arch | lightningcss's addon (8.2 MB for darwin-arm64), picked by npm at install for the platform it installs on | The whole binary is per target (Bun targets linux x64/arm64 glibc and musl, macOS, Windows) | `ClearScriptV8.<rid>` unpacked: osx-arm64 33.8 MB, linux-x64 58.9 MB, linux-arm64 57.6 MB, win-x64 29.9 MB. **No linux-musl (Alpine) package.** |
| JS and data files | `node_modules`: 11 MB for mjml-tailwind + tailwindcss (with lightningcss for one platform); **66 MB, 174 packages, with `mjml` 6 for rendering** | Inside the binary | `portable.iife.js` 0.5 MB, lightningcss IIFE 56 KB, `lightningcss_node.wasm` 15.1 MB (3.6 MB gzipped); render adds `cheerio/slim` 0.27 MB and `mjml-browser` 1.3 MB; plus ClearScript's ICU data (4.5 MB package) |
| Package size, all four RIDs | Script only, if Node and `npm ci` come from the deployment | 4 × 75 MB | 4 × 10.5–15.6 MB compressed NuGet packages |
| Jering adds | Jering (0.5 MB) and Microsoft.Extensions.DependencyInjection | | |

Not tested: cross-compiling the native Bun binary for other targets. Bun embeds a `.node` file only
when it is imported by literal path, so a real build would install each target's
`lightningcss-<platform>` package and generate that import per target. The wasm Bun binary
cross-compiles without that, but it is too slow and too large in memory to use.

## Operational risks

| | Node sidecar (and Bun binary) | ClearScript | Jering |
|---|---|---|---|
| Process lifetime | The child exits when its stdin closes. **Checked**: after `kill -9` of the .NET process, all four pooled sidecars (and the Bun binary) were gone within 2 s. | In-process: none. | Checked the same way: its four Node processes were gone within 3 s. |
| Crashes | A crashed sidecar fails its pending requests with an `IOException`. A package must add restart-on-exit (not built here). A crash in mjml-tailwind can't take the .NET process down. **A package copying `SidecarHost` must keep its request bookkeeping exact**: register cancellation before writing, remove and fault the pending entry when the write is cancelled or the pipe breaks, and fail every pending request (and any registered after) once the process exits. Otherwise callers wait forever on a dead sidecar and the pending table leaks. | A V8 crash takes down the .NET process (it happened, below). | Jering restarts its Node process itself. |
| Thread safety | Any number of callers; requests multiplexed by id. Node runs them on one thread, so pool processes for throughput (pool of 4: 3.1× one process). | One call per engine at a time; pool engines (pool of 4: 3.4×), each with its own isolate. | Its MultiProcess mode is the pool. |
| Options and themes | A config file (JSON) when the process starts; one process (or one instance inside it, as `jering-module.cjs` keys them) per theme. `@plugin`/`@config`/`@import` work, resolved from the config file's folder. | The options as JSON per engine. No `@plugin`/`@config` (no module loader). | As the sidecar. |
| Diagnostics | Come back with every response (here as formatted lines; a package would send the structured objects). Node's own errors go to the sidecar's stderr, which a package should capture into `ILogger`. | Script exceptions surface as `ScriptEngineException` with a JS stack. | Wrapped in Jering's `InvocationException`. |
| Start-up cost | 37–57 ms process start (Tailwind compile included) + 10–14 ms first transform. | 66–94 ms + 114–132 ms first transform, per engine. | 174 ms + 13 ms. |

### ClearScript problems

1. **A crash when an engine is disposed within seconds of starting.** The process dies with
   `InvalidOperationException: Handle is not initialized` in a ClearScript thunk, on a thread-pool
   thread. That is V8's background wasm compiler, still tiering up the 15 MB lightningcss module,
   calling back into a disposed engine. It reproduced every time `verify` disposed engines between
   configs. It went away with `V8GlobalFlags.DisableBackgroundWork`, or with an 8 s delay before
   disposing. Disposing the script objects .NET holds before their engine is necessary but not enough.
2. **An intermittent `RuntimeError: memory access out of bounds` inside lightningcss-wasm**, on the
   first transforms of a new engine, under BenchmarkDotNet only (it calls the host synchronously from
   its own thread). It happened in 3 of 4 processes with background work off, 0 of 4 with it on when
   run alone, and 1 of 2 with it on after another host had run. Thread stack size was ruled out
   (256 KB to 8 MB all passed with background work off). The harness never hit it in more than
   100,000 ClearScript transforms.
3. **A hang**: calling a fresh engine synchronously from a dedicated 256 KB thread with background
   work on hung until the 60 s timeout.

These weren't root-caused, inside the time box. Any of them would have to be understood before an
in-process V8 host could be a default.

## Jint and Wasmtime (feasibility)

- **Jint 4.18.2 has no WebAssembly** (`typeof WebAssembly` is `undefined`), so lightningcss-wasm can't
  load. With lightningcss replaced by an identity transform, the rest runs: `portable.iife.js` loads in
  121 ms, `createMjmlTailwind` takes 187 ms, and each `card.mjml` transform takes 583 → 151 ms over
  five calls. That is 150–600× the Node sidecar, and the output is wrong without lowering (full of
  `unfolded-calc` warnings). mjml-browser 6 does run in Jint, identical HTML, 17–144 ms per template.
- **Wasmtime 50 compiles `lightningcss_node.wasm` in 1.1 s**, but the module is an N-API addon built
  for `napi-wasm`. It imports 46 `napi_*` functions (objects, strings, arrays, typed arrays,
  references, errors, promises) plus `await_promise_sync` and `__getrandom_v03_custom`. A .NET host
  would need an N-API emulation with a JS-like value model just to call `transform`, and Jint's speed
  would still rule the whole thing out. Wasmtime also adds 23–30 MB of native code per RID.
- A native lightningcss build exposed to .NET through P/Invoke (lightningcss has a C API crate) would
  remove WebAssembly from the picture, but Tailwind itself still needs a fast JavaScript engine, so
  it doesn't change the answer.

## What a .NET package should look like

For an Mjml.Net add-on (say `Mjml.Net.Tailwind`):

- `ITailwindTransformer.TransformAsync(string mjml, CancellationToken)` returning the MJML and
  structured diagnostics; `AssertNoErrors()` as in the JS API.
- A **build-time** path: an MSBuild target that transforms `*.mjml` items (a sidecar for the whole
  build, not a process per file) and fails the build on errors, printing `file:line:col` diagnostics
  so they show up in the IDE.
- A **runtime** path: `NodeSidecarTransformer` (default; finds `node` on PATH or a configured path; a
  small pool; restart on exit; stderr into `ILogger`; one instance per config file) and an optional
  `runtimes/<rid>/native` package carrying the Bun-compiled binary for servers without Node.
- The JS side bundled into one `.mjs` file (dist + tailwindcss, with lightningcss's native addon
  loaded by path), so the package doesn't depend on an `npm install` at deploy time.
- Keep the request/response JSON source-generated, so hosts can publish with Native AOT.
- Until Mjml.Net renders MJML 6: a `render: true` option that has the sidecar call `mjml` 6 and
  return HTML, removed once Mjml.Net has MJML 6.

## Limits of this experiment

- One machine (macOS arm64). Linux and Windows numbers, and the Linux/Windows ClearScript and Bun
  builds, were not run. RSS on macOS counts pages V8 has freed but not returned; `footprint` showed
  ClearScript at 617 MB physical (1.3 GB peak) when RSS read 1.27 GB. The ratios between hosts should
  hold; absolute memory will differ on Linux.
- The ClearScript failures above were reproduced but not root-caused.
- The first full run's `jering-pool4` memory under-counted its Node processes (they start lazily);
  the numbers above are from the corrected rerun. The first run's `verify sidecar` (14/21) hit the
  `base` bug described above; the rerun after the fix is 21/21.
- Throughput is 8 callers on 18 cores; a pool larger than 4 wasn't tried.
