// Stopwatch harness for the hosting approaches. Every command is meant to finish well inside a minute.
//
//   verify   <host> [--render]                      every case against the CLI's reference output
//   cold     <host> [--render]                      this process: launch → first transformed template
//   coldrepeat <host> [--render] [--runs 5]         `cold` in N fresh processes, median
//   warm     <host> [--render] [--rounds 50]        sequential per-template latency
//   parallel <host> [--render] [--callers 8] [--seconds 10]   throughput and memory under load
//   probe-jint | probe-wasmtime                     feasibility checks for a pure .NET engine
//   probe-cancel <host>                             50 calls cancelled within 0-150 ms, then check the host still answers correctly
//   probe-stack [--kb 512] [--render]               ClearScript called from a thread with that much stack
//
// Results are printed and appended to results/results.jsonl.

using System.Diagnostics;
using System.Text.Json.Nodes;
using Harness;
using Hosts;

var launched = Process.GetCurrentProcess().StartTime.ToUniversalTime();
var main = Stopwatch.StartNew();

if (args.Length == 0)
{
    Console.Error.WriteLine($"usage: Harness <verify|cold|coldrepeat|warm|parallel|probe-jint|probe-wasmtime> <host> [options]\nhosts: {HostFactory.Names}");
    return 2;
}

var command = args[0];
var hostName = args.Length > 1 && !args[1].StartsWith("--") ? args[1] : "";
var render = args.Contains("--render");
int Option(string name, int fallback) =>
    Array.IndexOf(args, name) is var i and >= 0 && i + 1 < args.Length ? int.Parse(args[i + 1]) : fallback;

var cases = Case.Load();
var themeConfig = cases.First(c => c.Config == "theme").FullConfigPath;
// The performance corpus: everything that transforms cleanly under the theme config.
var perfCases = cases.Where(c => c.Config == "theme" && c.Exit == 0).ToList();
var perfSources = perfCases.Select(c => (c.Name, c.Source)).ToArray();

switch (command)
{
    case "verify": return await Verify();
    case "cold": return await Cold();
    case "coldrepeat": return await ColdRepeat();
    case "warm": return await Warm();
    case "parallel": return await Parallel();
    case "probe-jint": return Probes.Jint(themeConfig!, perfSources[1].Source);
    case "probe-wasmtime": return Probes.Wasmtime();
    case "probe-cancel": return await Probes.Cancel(hostName, themeConfig!, perfCases);
    case "probe-stack": return await Probes.Stack(themeConfig!, perfSources, Option("--kb", 512), render);
    default:
        Console.Error.WriteLine($"unknown command {command}");
        return 2;
}

async Task<int> Verify()
{
    var failures = 0;
    var unsupported = 0;
    var unexpected = new List<string>();
    var checks = 0;
    // The portable build has no module loader, so only hosts on Node's own entry can load @plugin.
    // Every other start failure is a broken host, and fails the command.
    bool MayNotStart(string config) =>
        config == "theme-plugin" && (hostName.StartsWith("clearscript") || hostName.StartsWith("bun"));
    foreach (var group in cases.GroupBy(c => c.Config))
    {
        await using var host = HostFactory.Create(hostName, render);
        try
        {
            await host.StartAsync(group.First().FullConfigPath);
        }
        catch (Exception e)
        {
            var expected = MayNotStart(group.Key);
            Console.WriteLine($"  {group.Key}: host did not start{(expected ? " (expected: no @plugin support)" : "")}: {e.Message.Split('\n')[0]}");
            unsupported += group.Count();
            if (!expected) unexpected.Add($"{group.Key} did not start");
            continue;
        }
        foreach (var c in group)
        {
            var label = $"{c.Config}/{c.Name}";
            var expectedDiagnostics = c.ExpectedText("stderr").Split('\n', StringSplitOptions.RemoveEmptyEntries);
            HostResult r;
            try
            {
                r = await host.TransformAsync(c.Source, false);
            }
            catch (Exception e)
            {
                // A host that dies mid-run (a sidecar that exited, an engine that threw) is a failure.
                failures++;
                Console.WriteLine($"  FAILED {label}: host threw {e.GetType().Name}: {e.Message.Split('\n')[0]}");
                continue;
            }
            checks++;
            var problems = new List<string>();
            if (r.Error != null) problems.Add($"host error: {r.Error}");
            if (r.Failed != (c.Exit != 0)) problems.Add($"failed={r.Failed}, CLI exit {c.Exit}");
            if (!r.Diagnostics.SequenceEqual(expectedDiagnostics)) problems.Add($"diagnostics differ: [{string.Join(" | ", r.Diagnostics)}] vs [{string.Join(" | ", expectedDiagnostics)}]");
            if (c.Exit == 0 && r.Mjml != c.ExpectedText("mjml")) problems.Add($"MJML differs ({FirstDifference(r.Mjml, c.ExpectedText("mjml"))})");
            if (c.Exit == 0 && (!hostName.StartsWith("clearscript") || render))
            {
                try
                {
                    var h = await host.TransformAsync(c.Source, true);
                    checks++;
                    if (h.Html != c.ExpectedText("html")) problems.Add($"HTML differs ({FirstDifference(h.Html ?? "", c.ExpectedText("html"))})");
                }
                catch (Exception e)
                {
                    problems.Add($"host threw {e.GetType().Name} rendering HTML: {e.Message.Split('\n')[0]}");
                }
            }
            if (problems.Count == 0) continue;
            failures++;
            Console.WriteLine($"  MISMATCH {label}: {string.Join("; ", problems)}");
        }
    }
    var total = cases.Count;
    Console.WriteLine($"{hostName}{(render ? " --render" : "")}: {total - failures - unsupported}/{total} cases identical ({checks} outputs compared), {failures} mismatched, {unsupported} not run");
    if (checks == 0) unexpected.Add("no case ran");
    if (unexpected.Count > 0) Console.WriteLine($"  FAILED: {string.Join("; ", unexpected)}");
    Record(new JsonObject { ["cmd"] = "verify", ["cases"] = total, ["identical"] = total - failures - unsupported, ["mismatched"] = failures, ["notRun"] = unsupported, ["unexpectedlyNotRun"] = string.Join("; ", unexpected), ["outputsCompared"] = checks });
    return failures == 0 && unexpected.Count == 0 ? 0 : 1;
}

static string FirstDifference(string a, string b)
{
    var i = 0;
    while (i < a.Length && i < b.Length && a[i] == b[i]) i++;
    string Around(string s) => "\"" + s.Substring(Math.Max(0, i - 20), Math.Min(60, s.Length - Math.Max(0, i - 20))).Replace("\n", "\\n") + "\"";
    return $"at {i}: {Around(a)} vs {Around(b)}";
}

async Task<int> Cold()
{
    var card = perfCases.First(c => c.Name == "card").Source;
    var beforeHost = main.Elapsed.TotalMilliseconds;
    await using var host = HostFactory.Create(hostName, render);
    var sw = Stopwatch.StartNew();
    await host.StartAsync(themeConfig);
    var started = sw.Elapsed.TotalMilliseconds;
    var r = await host.TransformAsync(card, render);
    var first = sw.Elapsed.TotalMilliseconds;
    if (r.Failed || r.Error != null) throw new InvalidOperationException($"cold run failed: {r.Error} {string.Join(" | ", r.Diagnostics)}");
    var fromLaunch = (DateTime.UtcNow - launched).TotalMilliseconds;
    var rss = Process.GetCurrentProcess().WorkingSet64 + host.ChildPids.Sum(ProcessMemory.WorkingSet);
    var result = new JsonObject
    {
        ["cmd"] = "cold",
        ["runtimeToMainMs"] = Math.Round(fromLaunch - main.Elapsed.TotalMilliseconds, 1),
        ["mainToHostMs"] = Math.Round(beforeHost, 1),
        ["startMs"] = Math.Round(started, 1),
        ["firstTransformMs"] = Math.Round(first - started, 1),
        ["hostToFirstResultMs"] = Math.Round(first, 1),
        ["launchToFirstResultMs"] = Math.Round(fromLaunch, 1),
        ["rssMB"] = Math.Round(rss / 1048576.0, 1),
    };
    if (host is ClearScriptHost cs)
        result["breakdown"] = new JsonArray(cs.Timings.Select(t => (JsonNode)$"{t.Step}: {t.Ms:F0} ms").ToArray());
    Console.WriteLine(result.ToJsonString());
    if (!args.Contains("--no-record")) Record(result);
    return 0;
}

async Task<int> ColdRepeat()
{
    var runs = Option("--runs", 5);
    var self = Environment.ProcessPath!;
    var selfArgs = self.EndsWith("dotnet") ? new[] { typeof(Program).Assembly.Location } : [];
    var samples = new List<JsonObject>();
    var wall = new List<double>();
    for (var i = 0; i < runs; i++)
    {
        var psi = new ProcessStartInfo(self) { RedirectStandardOutput = true, UseShellExecute = false };
        foreach (var a in selfArgs) psi.ArgumentList.Add(a);
        foreach (var a in new[] { "cold", hostName, "--no-record" }) psi.ArgumentList.Add(a);
        if (render) psi.ArgumentList.Add("--render");
        var sw = Stopwatch.StartNew();
        using var p = Process.Start(psi)!;
        var line = (await p.StandardOutput.ReadToEndAsync()).Trim().Split('\n')[^1];
        await p.WaitForExitAsync();
        wall.Add(sw.Elapsed.TotalMilliseconds);
        if (p.ExitCode != 0) throw new InvalidOperationException($"cold run {i} failed");
        samples.Add(JsonNode.Parse(line)!.AsObject());
    }
    double Median(string key) => Stats.Median(samples.Select(s => s[key]!.GetValue<double>()).ToList());
    var result = new JsonObject
    {
        ["cmd"] = "cold",
        ["runs"] = runs,
        ["launchToFirstResultMs"] = Median("launchToFirstResultMs"),
        ["hostToFirstResultMs"] = Median("hostToFirstResultMs"),
        ["startMs"] = Median("startMs"),
        ["firstTransformMs"] = Median("firstTransformMs"),
        ["processWallMs"] = Math.Round(Stats.Median(wall), 1),
        ["rssMB"] = Median("rssMB"),
    };
    if (samples[0]["breakdown"] is JsonArray b) result["breakdownRun1"] = b.DeepClone();
    Console.WriteLine($"{hostName}{(render ? " --render" : "")} cold, median of {runs}: {result.ToJsonString()}");
    Record(result);
    return 0;
}

async Task<int> Warm()
{
    var rounds = Option("--rounds", hostName == "cli" ? 5 : 50);
    await using var host = HostFactory.Create(hostName, render);
    await host.StartAsync(themeConfig);
    for (var i = 0; i < Math.Min(10, rounds); i++)
        foreach (var (_, source) in perfSources) await host.TransformAsync(source, render);

    var perCase = perfSources.ToDictionary(s => s.Name, _ => new List<double>());
    var budget = Stopwatch.StartNew();
    var done = 0;
    for (; done < rounds && budget.Elapsed < TimeSpan.FromSeconds(40); done++)
        foreach (var (name, source) in perfSources)
        {
            var sw = Stopwatch.StartNew();
            var r = await host.TransformAsync(source, render);
            perCase[name].Add(sw.Elapsed.TotalMilliseconds);
            if (r.Failed || r.Error != null) throw new InvalidOperationException($"{name} failed: {r.Error}");
        }
    var all = perCase.Values.SelectMany(v => v).ToList();
    var rss = Process.GetCurrentProcess().WorkingSet64 + host.ChildPids.Sum(ProcessMemory.WorkingSet);
    var result = new JsonObject
    {
        ["cmd"] = "warm",
        ["rounds"] = done,
        ["medianMs"] = Stats.Median(all),
        ["p95Ms"] = Stats.Percentile(all, 95),
        ["perCase"] = new JsonObject(perCase.Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)new JsonObject
        {
            ["medianMs"] = Stats.Median(kv.Value),
            ["p95Ms"] = Stats.Percentile(kv.Value, 95),
        }))),
        ["rssMB"] = Math.Round(rss / 1048576.0, 1),
        ["dotnetRssMB"] = Math.Round(Process.GetCurrentProcess().WorkingSet64 / 1048576.0, 1),
    };
    Console.WriteLine($"{hostName}{(render ? " --render" : "")} warm: {result.ToJsonString()}");
    Record(result);
    return 0;
}

async Task<int> Parallel()
{
    var callers = Option("--callers", 8);
    var seconds = Option("--seconds", 10);
    await using var host = HostFactory.Create(hostName, render);
    await host.StartAsync(themeConfig);
    for (var i = 0; i < 3; i++)
        await Task.WhenAll(perfSources.Select(s => host.TransformAsync(s.Source, render)));

    long Rss() => Process.GetCurrentProcess().WorkingSet64 + host.ChildPids.Sum(ProcessMemory.WorkingSet);
    var idleRss = Rss();
    long peak = idleRss;
    using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(seconds));
    var sampler = Task.Run(async () =>
    {
        while (!stop.IsCancellationRequested)
        {
            peak = Math.Max(peak, Rss());
            try { await Task.Delay(100, stop.Token); } catch (OperationCanceledException) { }
        }
    });
    var latencies = new List<double>[callers];
    var sw = Stopwatch.StartNew();
    await Task.WhenAll(Enumerable.Range(0, callers).Select(c => Task.Run(async () =>
    {
        var mine = latencies[c] = [];
        for (var i = c; !stop.IsCancellationRequested; i++)
        {
            var t = Stopwatch.StartNew();
            var r = await host.TransformAsync(perfSources[i % perfSources.Length].Source, render);
            mine.Add(t.Elapsed.TotalMilliseconds);
            if (r.Failed || r.Error != null) throw new InvalidOperationException(r.Error);
        }
    })));
    var elapsed = sw.Elapsed.TotalSeconds;
    await sampler;
    var all = latencies.SelectMany(l => l).ToList();
    var result = new JsonObject
    {
        ["cmd"] = "parallel",
        ["callers"] = callers,
        ["seconds"] = Math.Round(elapsed, 2),
        ["completed"] = all.Count,
        ["perSecond"] = Math.Round(all.Count / elapsed, 1),
        ["medianMs"] = Stats.Median(all),
        ["p95Ms"] = Stats.Percentile(all, 95),
        ["idleRssMB"] = Math.Round(idleRss / 1048576.0, 1),
        ["peakRssMB"] = Math.Round(peak / 1048576.0, 1),
        ["processes"] = 1 + host.ChildPids.Count,
    };
    Console.WriteLine($"{hostName}{(render ? " --render" : "")} parallel: {result.ToJsonString()}");
    Record(result);
    return 0;
}

void Record(JsonObject result)
{
    result["host"] = hostName + (hostName.StartsWith("clearscript") && Environment.GetEnvironmentVariable("MTW_V8_NOBG") == "1" ? "(v8-no-background)" : "");
    result["render"] = render;
    result["aot"] = !System.Runtime.CompilerServices.RuntimeFeature.IsDynamicCodeSupported;
    result["at"] = DateTime.UtcNow.ToString("O");
    Directory.CreateDirectory(Paths.Results);
    File.AppendAllText(Path.Combine(Paths.Results, "results.jsonl"), result.ToJsonString() + "\n");
}
