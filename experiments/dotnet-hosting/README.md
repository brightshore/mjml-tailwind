# Hosting mjml-tailwind from .NET

An experiment, not part of the package: ways a .NET 10 app (for example an Mjml.Net add-on) can run
mjml-tailwind, measured side by side and checked byte for byte against `node dist/cli.mjs`.
The findings and the recommendation are in [REPORT.md](REPORT.md).

## What is here

| Path | |
|---|---|
| `corpus/` | Extra inputs: two snippets from `test/portable.test.ts`, a larger `newsletter.mjml`, `plugin.mjml`, and a config that loads `test/fixtures/plugin.mjs`. The `examples/` templates and `examples/mjml-tailwind.config.json` (the custom theme) are used from where they are. |
| `js/build.mjs` | Builds `js/out/`: the reference outputs from the CLI for every input × config (`none`, `theme`, `theme-plugin`), `cases.json`, the IIFE bundles the embedded engines load (lightningcss-wasm, cheerio/slim, mjml-browser 6) and, when Bun is installed, the single-file sidecar binaries. |
| `js/sidecar.mjs`, `js/sidecar-protocol.mjs` | The long-lived Node sidecar: newline-delimited JSON over stdin/stdout. |
| `js/sidecar-bun.mjs`, `js/sidecar-bun-native.mjs` | The same sidecar compiled into one binary by `bun build --compile`, with lightningcss-wasm or with the native lightningcss addon embedded. |
| `js/jering-module.cjs` | The module Jering.Javascript.NodeJS invokes. |
| `js/engine-glue.js`, `js/atob.js` | What ClearScript loads after `dist/portable.iife.js`. |
| `dotnet/Hosts` | One class per approach behind `IMjmlTailwindHost`: `CliHost`, `SidecarHost` (+ `SidecarPool`), `JeringHost`, `ClearScriptHost`. |
| `dotnet/Harness` | The Stopwatch harness (`verify`, `cold`, `coldrepeat`, `warm`, `parallel`) and the Jint and Wasmtime feasibility probes. |
| `dotnet/Bench` | BenchmarkDotNet warm latency for the long-lived hosts. |
| `run-all.sh` | Every measurement in sequence (about ten minutes: run it in the background). |
| `results/` | Raw results of the runs REPORT.md quotes (`*.jsonl`, one JSON object per measurement). |

## Rerunning it

Needs Node 22+ (24 was used), the .NET 10 SDK and, for the single-file sidecar, Bun. `run-all.sh`
caps each command at 60 s with coreutils' `timeout` (`brew install coreutils` on macOS, which
provides `gtimeout`); without it the commands run uncapped.

```sh
# at the repo root
npm install
npm run build

cd experiments/dotnet-hosting
(cd js && npm install && node build.mjs)
dotnet build dotnet/Harness -c Release
./run-all.sh                     # appends to results/results.jsonl
```

If `dotnet build` picks up a different SDK's MSBuild (an `MSBuildSDKsPath` or
`MSBuildExtensionsPath` exported in your shell), unset those two variables first.

Single commands, each well under a minute (`H=dotnet/Harness/bin/Release/net10.0/Harness`):

```sh
$H verify sidecar                       # every case against the CLI's output, MJML and HTML
$H coldrepeat clearscript --runs 5      # launch → first transformed template, 5 fresh processes
$H warm jering --render                 # sequential latency, transform + MJML 6 render
$H parallel sidecar-pool4 --callers 8 --seconds 10
$H probe-cancel sidecar                # 50 calls cancelled at random; the host must still answer correctly
$H probe-jint
$H probe-wasmtime
```

Hosts: `cli`, `sidecar`, `sidecar-poolN`, `jering`, `jering-poolN`, `clearscript`,
`clearscript-poolN`, `bun`, `bun-poolN`, `bun-native`, `bun-native-poolN`. `--render` adds the MJML 6
render to HTML in the same host (Node's `mjml` for the Node and Bun hosts, `mjml-browser` for
ClearScript).

Environment knobs: `MTW_NODE` (the node binary), `MTW_EXPERIMENT` (this folder, if the harness can't
find it), `MTW_V8_NOBG=1` (ClearScript with V8 background work off; see REPORT.md),
`MTW_V8_DISPOSE_DELAY_MS`.

BenchmarkDotNet (in-process toolchain, 3 warmup and 15 measured iterations, about 8 s per
benchmark). Run it two hosts at a time so each run stays under a minute:

```sh
dotnet build dotnet/Bench -c Release
MTW_BENCH_HOSTS=sidecar,jering dotnet dotnet/Bench/bin/Release/net10.0/Bench.dll --filter '*'
MTW_BENCH_HOSTS=clearscript,bun-native dotnet dotnet/Bench/bin/Release/net10.0/Bench.dll --filter '*'
```

Native AOT:

```sh
dotnet publish dotnet/Harness -c Release -r osx-arm64 -p:PublishAot=true -o dotnet/publish/aot
HARNESS=dotnet/publish/aot/Harness ./run-all.sh   # the Jering lines fail under AOT: see REPORT.md
```

The repo's `biome.json` excludes this folder's generated output (`js/out`, `js/node_modules`,
`dotnet/`), so `npm run lint` checks only the experiment's own JS.
