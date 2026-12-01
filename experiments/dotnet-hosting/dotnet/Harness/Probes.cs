using System.Diagnostics;
using Hosts;
using Jint;
using Jint.Native;

namespace Harness;

/// <summary>Time-boxed feasibility checks for a pure .NET JavaScript engine (Jint) and Wasmtime.</summary>
public static class Probes
{
    public static int Jint(string configPath, string card)
    {
        string Read(string path) => File.ReadAllText(path);
        var engine = new Engine(o => o.TimeoutInterval(TimeSpan.FromSeconds(50)));
        var sw = Stopwatch.StartNew();
        engine.Execute(Read(Path.Combine(Paths.Repo, "dist", "portable.iife.js")), "portable.iife.js");
        Console.WriteLine($"jint: loaded dist/portable.iife.js in {sw.ElapsedMilliseconds} ms");
        Console.WriteLine($"jint: typeof WebAssembly = {engine.Evaluate("typeof WebAssembly")}");

        // lightningcss-wasm can't load without WebAssembly. Stand in an identity transform (CSS passes
        // through unlowered) to see whether the rest of the pipeline runs, and how fast.
        engine.SetValue("configJson", File.ReadAllText(configPath));
        engine.SetValue("card", card);
        try
        {
            sw.Restart();
            engine.Evaluate("""
                globalThis.ready = MjmlTailwind.createMjmlTailwind({
                  ...JSON.parse(configJson),
                  lightningcss: { transform: (o) => ({ code: o.code }) },
                }).then((tw) => { globalThis.tw = tw; });
                ready
                """).UnwrapIfPromise();
            Console.WriteLine($"jint: createMjmlTailwind with an identity lightningcss: {sw.ElapsedMilliseconds} ms");
            for (var i = 0; i < 5; i++)
            {
                sw.Restart();
                var json = engine.Evaluate("tw.transform(card).then((r) => JSON.stringify({ n: r.mjml.length, d: r.diagnostics.map((d) => d.code) }))").UnwrapIfPromise();
                Console.WriteLine($"jint: transform card #{i + 1}: {sw.ElapsedMilliseconds} ms -> {json}");
            }
        }
        catch (Exception e)
        {
            Console.WriteLine($"jint: transform pipeline failed after {sw.ElapsedMilliseconds} ms: {e.GetType().Name}: {e.Message.Split('\n')[0]}");
        }

        // The render half needs no WebAssembly: try mjml-browser 6 in Jint on its own.
        try
        {
            var render = new Engine(o => o.TimeoutInterval(TimeSpan.FromSeconds(50)));
            sw.Restart();
            render.Execute(Read(Path.Combine(Paths.Js, "atob.js")));
            render.Execute(Read(Path.Combine(Paths.JsOut, "cheerio-slim.iife.js")), "cheerio-slim.iife.js");
            render.Execute(Read(Path.Combine(Paths.JsOut, "mjml-browser.js")), "mjml-browser.js");
            Console.WriteLine($"jint: loaded cheerio/slim + mjml-browser in {sw.ElapsedMilliseconds} ms");
            var cases = Case.Load().Where(c => c.Config == "theme" && c.Exit == 0).ToList();
            foreach (var c in cases)
            {
                render.SetValue("src", c.ExpectedText("mjml"));
                sw.Restart();
                var html = render.Evaluate("Promise.resolve(mjml(src, { validationLevel: 'strict' })).then((r) => r.html)").UnwrapIfPromise().AsString();
                var first = sw.ElapsedMilliseconds;
                sw.Restart();
                render.Evaluate("Promise.resolve(mjml(src, { validationLevel: 'strict' })).then((r) => r.html)").UnwrapIfPromise();
                Console.WriteLine($"jint: mjml-browser render {c.Name}: first {first} ms, again {sw.ElapsedMilliseconds} ms, identical to node mjml: {html == c.ExpectedText("html")}");
            }
        }
        catch (Exception e)
        {
            Console.WriteLine($"jint: mjml-browser failed after {sw.ElapsedMilliseconds} ms: {e.GetType().Name}: {e.Message.Split('\n')[0]}");
        }
        return 0;
    }

    /// <summary>
    /// 50 concurrent calls, each cancelled after 0-150 ms, then every template once more without
    /// cancellation: the host must still answer, with the CLI's output, and leave no child behind
    /// that it doesn't own.
    /// </summary>
    public static async Task<int> Cancel(string hostName, string configPath, List<Case> cases)
    {
        await using var host = HostFactory.Create(hostName, false);
        await host.StartAsync(configPath);
        foreach (var c in cases) await host.TransformAsync(c.Source, false);
        var before = ProcessMemory.Children(Environment.ProcessId).Length;
        var random = new Random(1);
        var outcomes = await Task.WhenAll(Enumerable.Range(0, 50).Select(async i =>
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(random.Next(0, 151)));
            try
            {
                await host.TransformAsync(cases[i % cases.Count].Source, false, cts.Token);
                return "completed";
            }
            catch (OperationCanceledException) { return "cancelled"; }
            catch (Exception e) { return $"failed: {e.GetType().Name}"; }
        }));
        foreach (var g in outcomes.GroupBy(o => o)) Console.WriteLine($"{hostName}: {g.Count()} {g.Key}");

        var wrong = 0;
        foreach (var c in cases)
        {
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var r = await host.TransformAsync(c.Source, false, limit.Token);
            if (r.Mjml != c.ExpectedText("mjml")) wrong++;
        }
        await Task.Delay(500); // let killed CLI children be reaped
        var after = ProcessMemory.Children(Environment.ProcessId).Length;
        Console.WriteLine($"{hostName}: afterwards {cases.Count - wrong}/{cases.Count} templates identical; child processes {before} before, {after} after");
        return wrong == 0 && after <= before ? 0 : 1;
    }

    /// <summary>
    /// ClearScript transforms called from a thread with a given stack size. V8 runs wasm on the
    /// calling thread's native stack, so lightningcss's deep recursion depends on it.
    /// </summary>
    public static async Task<int> Stack(string configPath, (string Name, string Source)[] sources, int kb, bool render)
    {
        await using var host = new ClearScriptHost(1, render);
        await host.StartAsync(configPath);
        var ok = 0;
        string? error = null;
        var thread = new Thread(() =>
        {
            try
            {
                foreach (var (_, source) in sources)
                {
                    var r = host.TransformAsync(source, render).GetAwaiter().GetResult();
                    if (r.Failed || r.Error != null) throw new InvalidOperationException(r.Error);
                    ok++;
                }
            }
            catch (Exception e) { error = e.Message.Split('\n')[0]; }
        }, kb * 1024);
        thread.Start();
        thread.Join();
        Console.WriteLine($"stack {kb} KB: {ok}/{sources.Length} transforms ok{(error is null ? "" : $", then: {error}")}");
        return error is null ? 0 : 1;
    }

    public static int Wasmtime()
    {
        var path = Path.Combine(Paths.Repo, "node_modules", "lightningcss-wasm", "lightningcss_node.wasm");
        using var engine = new global::Wasmtime.Engine();
        var sw = Stopwatch.StartNew();
        using var module = global::Wasmtime.Module.FromFile(engine, path);
        Console.WriteLine($"wasmtime: compiled lightningcss_node.wasm ({new FileInfo(path).Length / 1048576.0:F1} MB) in {sw.ElapsedMilliseconds} ms");
        var imports = module.Imports.ToList();
        Console.WriteLine($"wasmtime: {imports.Count} imports, modules [{string.Join(", ", imports.Select(i => i.ModuleName).Distinct())}]");
        Console.WriteLine($"wasmtime: N-API imports: {imports.Count(i => i.Name.StartsWith("napi_"))}; others: {string.Join(", ", imports.Where(i => !i.Name.StartsWith("napi_")).Select(i => i.Name))}");
        Console.WriteLine($"wasmtime: N-API functions needed: {string.Join(" ", imports.Where(i => i.Name.StartsWith("napi_")).Select(i => i.Name[5..]))}");
        Console.WriteLine($"wasmtime: exports: {string.Join(", ", module.Exports.Select(e => e.Name).Take(20))}");
        return 0;
    }
}
