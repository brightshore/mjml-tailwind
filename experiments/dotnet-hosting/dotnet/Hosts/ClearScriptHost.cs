using System.Text.Json;
using System.Threading.Channels;
using Microsoft.ClearScript;
using Microsoft.ClearScript.JavaScript;
using Microsoft.ClearScript.V8;

namespace Hosts;

/// <summary>
/// Approach 3: V8 in-process through Microsoft.ClearScript.V8. Each engine loads
/// dist/portable.iife.js, lightningcss-wasm (the wasm bytes from the lightningcss-wasm package) and
/// js/engine-glue.js, and compiles the Tailwind design once. With render=true it also loads
/// mjml-browser 6 (plus cheerio/slim and an atob shim) to render HTML in the same engine.
///
/// A V8 engine runs one call at a time, so parallel callers rent engines from a pool, each with its
/// own V8 runtime (isolate) so they really run in parallel.
/// </summary>
public sealed class ClearScriptHost(int engines = 1, bool render = false) : IMjmlTailwindHost
{
    sealed class Engine(V8ScriptEngine engine, ScriptObject glue)
    {
        public V8ScriptEngine V8 { get; } = engine;
        public ScriptObject Glue { get; } = glue;
    }

    static ClearScriptHost()
    {
        if (Environment.GetEnvironmentVariable("MTW_V8_NOBG") == "1") V8Settings.GlobalFlags |= V8GlobalFlags.DisableBackgroundWork;
    }

    readonly Channel<Engine> _idle = Channel.CreateUnbounded<Engine>();
    readonly List<Engine> _all = [];

    public string Name => (engines == 1 ? "clearscript" : $"clearscript-pool{engines}") + (render ? "+mjml" : "");
    public IReadOnlyCollection<int> ChildPids => [];

    /// <summary>Time spent creating each engine, for the cold-start breakdown.</summary>
    public List<(string Step, double Ms)> Timings { get; } = [];

    static string Read(string path) => File.ReadAllText(path);

    public async Task StartAsync(string? configPath, CancellationToken ct = default)
    {
        var configJson = configPath is null ? null : File.ReadAllText(configPath);
        var wasm = await File.ReadAllBytesAsync(Path.Combine(Paths.Repo, "node_modules", "lightningcss-wasm", "lightningcss_node.wasm"), ct);
        var scripts = new List<(string Name, string Code)>
        {
            ("portable.iife.js", Read(Path.Combine(Paths.Repo, "dist", "portable.iife.js"))),
            ("lightningcss.iife.js", Read(Path.Combine(Paths.JsOut, "lightningcss.iife.js"))),
        };
        if (render)
        {
            scripts.Add(("atob.js", Read(Path.Combine(Paths.Js, "atob.js"))));
            scripts.Add(("cheerio-slim.iife.js", Read(Path.Combine(Paths.JsOut, "cheerio-slim.iife.js"))));
            scripts.Add(("mjml-browser.js", Read(Path.Combine(Paths.JsOut, "mjml-browser.js"))));
        }
        scripts.Add(("engine-glue.js", Read(Path.Combine(Paths.Js, "engine-glue.js"))));

        // Engines start in parallel; each is independent (own isolate, own wasm instance).
        var starting = Enumerable.Range(0, engines).Select(i => Task.Run(() => CreateAsync(i, scripts, wasm, configJson), ct)).ToArray();
        try
        {
            await Task.WhenAll(starting);
        }
        catch
        {
            // One engine failed: release the ones that did start, since the pool never owns them.
            foreach (var t in starting)
                if (t.IsCompletedSuccessfully) Release(t.Result.V8, t.Result.Glue);
            throw;
        }
        foreach (var t in starting)
        {
            _all.Add(t.Result);
            _idle.Writer.TryWrite(t.Result);
        }
    }

    // Script objects .NET holds go before their engine: disposing the engine first leaves those
    // handles dangling, and V8 crashes the process when they are finalized.
    static void Release(V8ScriptEngine v8, params ScriptObject?[] held)
    {
        foreach (var o in held) o?.Dispose();
        v8.Dispose();
    }

    async Task<Engine> CreateAsync(int index, List<(string Name, string Code)> scripts, byte[] wasm, string? configJson)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var v8 = new V8ScriptEngine(V8ScriptEngineFlags.EnableTaskPromiseConversion);
        ScriptObject? bytesObject = null;
        ScriptObject? glue = null;
        double loaded;
        try
        {
            foreach (var (name, code) in scripts)
                v8.Execute(new DocumentInfo(name), code);
            loaded = sw.Elapsed.TotalMilliseconds;

            var bytes = (ITypedArray<byte>)v8.Evaluate($"new Uint8Array({wasm.Length})");
            bytesObject = (ScriptObject)bytes;
            bytes.WriteBytes(wasm, 0, (ulong)wasm.Length, 0);
            glue = (ScriptObject)v8.Evaluate("__mtw");
            await (Task<object>)glue.InvokeMethod("init", configJson ?? "", bytes);
        }
        catch
        {
            // A failed start (a config the portable build can't load, a script error) owns its engine.
            Release(v8, bytesObject, glue);
            throw;
        }
        bytesObject.Dispose();
        lock (Timings)
        {
            Timings.Add(($"engine{index}: load scripts", loaded));
            Timings.Add(($"engine{index}: wasm + Tailwind compile", sw.Elapsed.TotalMilliseconds - loaded));
        }
        return new Engine(v8, glue);
    }

    public async Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default)
    {
        if (html && !render) throw new InvalidOperationException("This host was created without mjml-browser (render: false).");
        var engine = await _idle.Reader.ReadAsync(ct);
        try
        {
            var json = (string)await (Task<object>)engine.Glue.InvokeMethod("run", source, html);
            return JsonSerializer.Deserialize(json, HostsJson.Default.HostResult)!;
        }
        finally
        {
            _idle.Writer.TryWrite(engine);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (int.TryParse(Environment.GetEnvironmentVariable("MTW_V8_DISPOSE_DELAY_MS"), out var delay)) await Task.Delay(delay);
        foreach (var e in _all) Release(e.V8, e.Glue);
    }
}
