# MjmlTailwind for .NET

Use [mjml-tailwind](https://github.com/brightshore/mjml-tailwind) from a .NET app at runtime: write MJML 6 templates with Tailwind CSS v4 classes, and get plain MJML 6 (or rendered HTML) back.

The npm package stays the single source of truth. This package doesn't reimplement anything. It hosts the package's own CLI: it starts `mjml-tailwind serve` once, keeps it running, and sends it every template. The output is byte for byte what the CLI prints.

```csharp
await using var tailwind = new MjmlTailwindClient(new MjmlTailwindOptions
{
    ConfigPath = "mjml-tailwind.config.json",
});

var result = await tailwind.TransformAsync(template, new TransformOptions { Filename = "welcome.mjml" });
result.EnsureOk(); // throws, listing the diagnostics, when the template has errors
string mjml = result.Mjml!;
```

- About 1 ms per template once running (4 ms with HTML), instead of 55 to 200 ms for a one-off CLI call. See [Performance](#performance).
- Results are cached, keyed by a hash of their inputs.
- When the process exits, everything waiting on it fails at once, and the process restarts with backoff.
- It is Native AOT compatible and trim-safe, and its only dependency is `Microsoft.Extensions.Logging.Abstractions`.

## Install

Node.js 22 or later on the machine, and the npm package next to your app:

```sh
npm install mjml-tailwind tailwindcss
npm install mjml@6.0.0-alpha.1   # only to render HTML in Node (Html = true)
dotnet add package MjmlTailwind
dotnet add package MjmlTailwind.DependencyInjection   # optional: AddMjmlTailwind()
```

The package needs an mjml-tailwind version with `serve` (0.2.0 or later). With an older one, see [Fallback](#fallback-to-the-one-off-cli).

`MjmlTailwind` and `MjmlTailwind.DependencyInjection` are released with the npm package, from the same commit and at the same version: `MjmlTailwind` 0.2.0 goes with `mjml-tailwind` 0.2.0. Installing the same version of each is the simplest way to stay matched.

### Finding the CLI

With `CliPath` unset, the client looks for `node_modules/.bin/mjml-tailwind` in these directories, in order, and uses the first it finds:

1. `WorkingDirectory`, if you set it;
2. the app's base directory (`AppContext.BaseDirectory`, where the app's DLLs are);
3. the current directory, which is the content root for ASP.NET Core run from its project folder.

If none has it, the client looks for `mjml-tailwind` on `PATH`. When it finds the package's `dist/cli.mjs`, it runs that with `NodePath`, not through the `.bin` shim. That way `NodePath` applies, and nothing runs through a `.cmd` file on Windows.

The CLI is looked up again on every start, and in fallback mode on every call. A missing CLI is an ordinary start failure: it is retried with backoff, counts toward `MaxRestartAttempts`, and can lead to the fallback. Installing the CLI later is enough. Nothing remembers that it was missing.

Set `CliPath` to skip the search. It must exist:

- **A JavaScript file** (`.js`, `.mjs`, `.cjs`), such as `node_modules/mjml-tailwind/dist/cli.mjs`, runs with `NodePath` (default `node`, from `PATH`).
- **Anything else** runs directly as an executable. For example, a single binary built with `bun build --compile` from the CLI, for servers without Node.

To deploy, publish `node_modules` with the app, or install it on the server (`npm ci --omit=dev`), and point `CliPath` or `WorkingDirectory` at it.

## Usage with Mjml.Net

mjml-tailwind turns Tailwind classes into MJML attributes. Any MJML 6 renderer can then make the HTML. With [Mjml.Net](https://github.com/SebastianStehle/mjml-net):

```csharp
using Mjml.Net;
using MjmlTailwind;

await using var tailwind = new MjmlTailwindClient(new MjmlTailwindOptions { ConfigPath = "mjml-tailwind.config.json" });
var mjmlRenderer = new MjmlRenderer();

async Task<string> RenderAsync(string template, string name, CancellationToken cancellationToken)
{
    var result = (await tailwind.TransformAsync(template, new TransformOptions { Filename = name }, cancellationToken)).EnsureOk();
    var (html, errors) = mjmlRenderer.Render(result.Mjml!, new MjmlOptions { Beautify = false });
    if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors.Select(e => e.Error)));
    return html;
}
```

**MJML 6 and Mjml.Net.** mjml-tailwind writes MJML 6: it relies on MJML 6's `--dark` and `--responsive` attributes. Rendering its output in .NET needs an Mjml.Net release with MJML 6 support, which is still in progress. Until then, render in Node through the same process with `Html = true`. That needs the `mjml@6.0.0-alpha.1` npm package installed:

```csharp
var result = await tailwind.TransformAsync(template, new TransformOptions { Filename = "welcome.mjml", Html = true });
string html = result.EnsureOk().Html!;
```

Templates that ship with the app can also be transformed at build time with the CLI (`npx mjml-tailwind welcome.mjml -c mjml-tailwind.config.json -o welcome.out.mjml`). The deployed app then needs no Node at all. This package is for templates that arrive at runtime, such as ones from a CMS or edited by users.

### Dependency injection

`MjmlTailwind.DependencyInjection` registers one client as a singleton, also as `IMjmlTailwindClient`, with logging from the container. The container disposes it on shutdown, which stops its processes.

```csharp
builder.Services.AddMjmlTailwind(options =>
{
    options.ConfigPath = Path.Combine(builder.Environment.ContentRootPath, "mjml-tailwind.config.json");
    options.WorkingDirectory = builder.Environment.ContentRootPath;
});
```

## Configuration

`MjmlTailwindOptions` is copied when the client is constructed.

| Option | Default | |
|---|---|---|
| `CliPath` | found (above) | The CLI: a JavaScript file run with `NodePath`, or an executable. |
| `NodePath` | `node` | Node.js, for a JavaScript `CliPath`. |
| `ConfigPath` | none | The CLI's `--config` file (`.json`, `.js` or `.mjs`). `@import` and `@plugin` paths in it resolve from its folder, as with the CLI. |
| `Strict` | `false` | `--strict`: warnings make `Ok` false. |
| `AutoDark` | `true` | `false` passes `--no-auto-dark`. |
| `WorkingDirectory` | current directory | Where the processes run, and where the CLI search starts. Relative `CliPath` and `ConfigPath` resolve from it. |
| `PoolSize` | 1 | How many `serve` processes. One process uses one core. Requests go to the process with the fewest requests waiting. |
| `StartupTimeout` | 30 s | How long a process may take to print its ready line. |
| `ShutdownTimeout` | 2 s | On dispose, how long a process gets to exit after its stdin closes, before its process tree is killed. |
| `RestartDelay` | 100 ms | The first restart delay. It doubles with each consecutive failure... |
| `MaxRestartDelay` | 30 s | ...up to this. |
| `MaxRestartAttempts` | 10 | Consecutive failures before a process slot stops restarting. A process that answered anything resets the count. |
| `CacheEnabled` | `true` | Cache results. |
| `CacheCapacity` | 1000 | Results kept, least recently used dropped first. |
| `CacheVersion` | none | Mixed into the cache key: change it to invalidate the cache. |
| `FallbackToCli` | `false` | Run the one-off CLI per request when `serve` can't be used. |

One client runs one configuration. For several configs (several themes, say), create one client each.

## Results and errors

`TransformAsync(source, options, cancellationToken)` returns a `TransformResult`:

| Property | |
|---|---|
| `Ok` | `true` when there's no error diagnostic (and with `Strict`, no warning either). It follows the same rule as the CLI's exit code. |
| `Mjml` | The rewritten MJML. A result that isn't `Ok` still has it, but no HTML is rendered for it. |
| `Html` | The HTML, when `Html = true` and the result is `Ok`. |
| `Diagnostics` | Typed `Diagnostic` objects: `Severity`, `Code`, `Message`, `Tag`, `Line`, `Column`, `ClassName`, `Filename`. `ToString()` prints `file:line:col severity code message` as the CLI does. |
| `Error` | A failed request: `TransformErrorCode` `RequestTooLarge`, `MjmlMissing`, `RenderFailed` or `TransformFailed`. `CodeName` has the protocol's code. |

`EnsureOk()` returns the result, or throws `MjmlTailwindTransformException` listing what went wrong.

Template problems are diagnostics, and request problems are `Error`s, so neither throws. Failures of the process itself throw subclasses of `MjmlTailwindException`. Each carries the process's last stderr lines in `Stderr` and in its message:

| Exception | When |
|---|---|
| `MjmlTailwindProcessExitedException` | The process exited (crashed, or was killed) or its pipe broke before answering. Has `ExitCode`. |
| `MjmlTailwindProtocolException` | The process wrote something that isn't a response, or answered with the wrong id. The process is killed and restarted. Also thrown, inside the next one, for a protocol version this package doesn't know. |
| `MjmlTailwindUnavailableException` | No process can take the request. That covers a failed start (including a CLI that can't be found), a pending restart, and restarts that ran out. In fallback mode it also covers a CLI that can't be found. `StartAsync` throws it too. `InnerException` is the last failure, such as an `MjmlTailwindStartException`. |
| `MjmlTailwindStartException` | Never thrown by itself. It is the `InnerException` above when a start failed: the CLI wasn't found or `CliPath` doesn't exist, the process exited before its ready line (with the config error from stderr), or the start timed out. |

Requests are checked against the 8 MiB line limit (the `maxRequestBytes` from the ready line) before they are sent. The check is on the encoded JSON line, so escaping counts. Too large comes back as `Error.Code == RequestTooLarge`, and nothing is sent.

## How failures are handled

The process speaks [protocol 1](https://github.com/brightshore/mjml-tailwind#protocol-1). The client checks `protocol` in the ready line and refuses any other version, with an error that names both. Restarting won't help, so it doesn't restart.

- **Requests are pipelined.** Many callers share one process. Each request goes out as one whole line without waiting for earlier responses. The process answers in order, so the oldest request waiting owns the next response. Its `id` is checked too, and a mismatch is a protocol error.
- **When the process exits,** for any reason, every request waiting on it fails at once with `MjmlTailwindProcessExitedException`. Later requests fail at once with `MjmlTailwindUnavailableException` until a restart is ready. With a pool, they go to the processes still running instead.
- **Restarts** happen in the background, after 100 ms, then 200 ms, 400 ms and so on up to `MaxRestartDelay`. After `MaxRestartAttempts` consecutive failures they stop. `StartAsync()` waits for a restart in progress.
- **Cancellation** stops the caller waiting at once, and never disturbs other calls:
  - A request not yet written is never sent.
  - Once a line has started into the pipe, it is always written whole. A part of a line would be glued to the next request and break the pairing.
  - A request already written keeps its place in the queue, and its response is read and thrown away when it comes.
  - If a write fails partway, the process is treated as broken: it is killed, everything waiting on it fails, and it restarts.
- **Stderr** is always read. Each line goes to the logger at `Warning`, and the last lines go into exceptions.
- **Dispose** closes each process's stdin, waits up to `ShutdownTimeout` for it to answer what it has read and exit, then kills its process tree.
- **No orphans.** A process exits by itself when its stdin closes, and the OS closes it when the .NET process dies, even from `kill -9`. The tests check this. The client also kills its processes on `AppDomain.ProcessExit`, for apps that exit without disposing.

## Cache

Results are cached in a bounded LRU, `CacheCapacity` entries, per client. The key is a SHA-256 of:

- the request: the source, the filename and the HTML flag;
- a fingerprint of the configuration: the config file's bytes, `Strict`, `AutoDark`, the CLI's version from its ready line, and `CacheVersion`.

The fingerprint is recomputed each time a process starts, so a config edit or CLI upgrade that a restart picks up gets new keys.

Concurrent calls with the same key share one request. Each caller can still cancel its own wait. The shared request carries on, and its result is cached for the rest. Results with an `Error` aren't cached. A template that fails with diagnostics is, since it fails the same way every time.

> **What the fingerprint can't see:** files the config pulls in itself, with `@import` and `@plugin` in its `css`, and anything a `.js`/`.mjs` config imports. Their changes take effect when the process restarts, but cached results don't know about them. Bump `CacheVersion` when you deploy such a change, for example by setting it to your app's build number. Or set `CacheEnabled = false`.

## Fallback to the one-off CLI

With `FallbackToCli = true`, the client runs the one-off CLI once per request when `serve` can't be used, and logs one warning. That covers a CLI older than `serve`, a start that failed, an unknown protocol version, and restarts running out. Results go through the same cache, keyed with the version from `mjml-tailwind --version`.

The fallback is coarser than `serve`:

- It is 55 ms per template, or about 200 ms with HTML, and it starts a Node process for every request that isn't cached.
- A template with errors returns diagnostics but no MJML.
- Diagnostics are parsed from the CLI's output lines, so `Tag` and `ClassName` are empty.
- `mj-include` doesn't resolve relative to `Filename`, since the source goes in on stdin.
- A render failure throws instead of returning `RenderFailed`.
- Cancelling a call kills its process and waits for it to exit.

**It is off by default.** The usual reason `serve` fails to start is a bad config or a missing package, and the one-off CLI fails the same way on every request, about 50 times slower. Under load, a silent fallback can turn a misconfiguration into a CPU problem that hides the real error. Off, the first request fails with the start error and the process's stderr, which is what you need to fix it. Turn the fallback on when you have to support an mjml-tailwind older than 0.2.0, or would rather be slow than down.

## Native AOT

The package sets `IsAotCompatible` and builds with no trim or AOT warnings. All JSON goes through a source-generated `JsonSerializerContext`, so there's no reflection-based serialization. Logging uses `LoggerMessage` source generation. An app that references it can publish with `PublishAot=true`. This was checked with a Native AOT console app that transforms a template through the package.

## Performance

Measured with `bench/MjmlTailwind.Bench` (`dotnet run -c Release --project bench/MjmlTailwind.Bench`), cache off, on the repo's three examples with their config:

| Per template | MJML, median / p95 | HTML, median / p95 |
|---|---|---|
| One-off CLI call, for reference | 54.8 ms | 203 ms |
| Cold start: new client to the first `card` result (Node start and Tailwind compile included) | 63.7 ms | 208 ms |
| `serve` driven by a bare NDJSON loop, the baseline | 0.70 / 0.88 ms | 1.34 / 1.97 ms |
| `MjmlTailwindClient`, cache off | **0.71 / 0.89 ms** | **1.31 / 1.84 ms** |
| `MjmlTailwindClient`, cache hit | 0.001 ms | 0.001 ms |

| 8 concurrent callers, cache off | MJML per second | HTML per second |
|---|---|---|
| Pool of 1 | 1,570 | 785 |
| Pool of 4 | 5,107 | 2,550 |

The client adds nothing measurable over the bare protocol. These numbers are from .NET 10.0.15, Node 24.16, an Apple M5 Pro and macOS arm64. The machine was busy with other work (load average 20 to 30 on 18 cores), so absolute times on a quiet machine should be lower. The comparison between rows holds, because they were measured in the same run. Starting from a Native AOT build of a small app, the first result (start included) took 51 ms.

## Developing

```sh
npm ci && npm run build        # the tests run against dist/cli.mjs
cd dotnet
dotnet build                   # warnings are errors, trim and AOT analysis included
dotnet test
dotnet pack -c Release -o artifacts
```

The packages take their version from `Directory.Build.props`, which the release keeps equal to `package.json`'s. Releasing is described in [the main README](../README.md#releasing).
