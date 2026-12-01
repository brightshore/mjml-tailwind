// Stopwatch benchmark: per-call latency through MjmlTailwindClient against the same `serve` driven
// by a bare NDJSON loop, so the package's own overhead shows; plus cold start, cache hits and
// throughput. Run from the repo after `npm run build`:
//   dotnet run -c Release --project dotnet/bench/MjmlTailwind.Bench
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using MjmlTailwind;

var repo = FindRepo();
var cli = Path.Combine(repo, "dist", "cli.mjs");
var config = Path.Combine(repo, "examples", "mjml-tailwind.config.json");
var templates = new[] { "button", "card", "list" }
    .Select(name => (Name: $"examples/{name}.mjml", Source: File.ReadAllText(Path.Combine(repo, "examples", $"{name}.mjml"))))
    .ToArray();
const int WarmUp = 20, Rounds = 200;

MjmlTailwindOptions Options(int pool = 1, bool cache = false) =>
    new() { CliPath = cli, ConfigPath = config, WorkingDirectory = repo, PoolSize = pool, CacheEnabled = cache };

Console.WriteLine($"{RuntimeInformationLine()}, {templates.Length} templates, {Rounds} rounds after {WarmUp} warm-up\n");
Console.WriteLine("| Measure | MJML median / p95 (ms) | HTML median / p95 (ms) |");
Console.WriteLine("|---|---|---|");

// Cold: a new client to the first result in hand (process start, Tailwind compile, first transform).
var cold = new Dictionary<bool, List<double>> { [false] = [], [true] = [] };
for (var i = 0; i < 5; i++)
{
    foreach (var html in new[] { false, true })
    {
        var watch = Stopwatch.StartNew();
        await using var client = new MjmlTailwindClient(Options());
        (await client.TransformAsync(templates[1].Source, new TransformOptions { Filename = templates[1].Name, Html = html })).EnsureOk();
        cold[html].Add(watch.Elapsed.TotalMilliseconds);
    }
}
Console.WriteLine($"| Cold start, new client to first `card` result | {Median(cold[false]):0.0} | {Median(cold[true]):0.0} |");

// Raw: the same protocol by hand, one request at a time.
var raw = new Dictionary<bool, List<double>>();
using (var serve = RawServe.Start(cli, config, repo))
    foreach (var html in new[] { false, true })
        raw[html] = await Measure((source, name) => serve.Transform(source, name, html));
Console.WriteLine($"| Raw `serve`, bare NDJSON loop | {Summary(raw[false])} | {Summary(raw[true])} |");

var package = new Dictionary<bool, List<double>>();
await using (var client = new MjmlTailwindClient(Options()))
{
    await client.StartAsync();
    foreach (var html in new[] { false, true })
        package[html] = await Measure(async (source, name) =>
            (await client.TransformAsync(source, new TransformOptions { Filename = name, Html = html })).EnsureOk());
}
Console.WriteLine($"| `MjmlTailwindClient`, cache off | {Summary(package[false])} | {Summary(package[true])} |");

var hits = new Dictionary<bool, List<double>>();
await using (var client = new MjmlTailwindClient(Options(cache: true)))
    foreach (var html in new[] { false, true })
        hits[html] = await Measure(async (source, name) =>
            (await client.TransformAsync(source, new TransformOptions { Filename = name, Html = html })).EnsureOk());
Console.WriteLine($"| `MjmlTailwindClient`, cache hit | {Summary(hits[false], "0.000")} | {Summary(hits[true], "0.000")} |");

Console.WriteLine("\n| Throughput, 8 concurrent callers for 3 s, cache off | MJML per s | HTML per s |");
Console.WriteLine("|---|---|---|");
foreach (var pool in new[] { 1, 4 })
{
    await using var client = new MjmlTailwindClient(Options(pool));
    await client.StartAsync();
    var perSecond = new Dictionary<bool, double>();
    foreach (var html in new[] { false, true })
    {
        for (var i = 0; i < 4 * pool; i++) await client.TransformAsync(templates[i % 3].Source, new TransformOptions { Html = html });
        var count = 0;
        var watch = Stopwatch.StartNew();
        await Task.WhenAll(Enumerable.Range(0, 8).Select(caller => Task.Run(async () =>
        {
            for (var i = caller; watch.Elapsed < TimeSpan.FromSeconds(3); i++)
            {
                await client.TransformAsync(templates[i % 3].Source, new TransformOptions { Html = html });
                Interlocked.Increment(ref count);
            }
        })));
        perSecond[html] = count / watch.Elapsed.TotalSeconds;
    }
    Console.WriteLine($"| Pool of {pool} | {perSecond[false]:0} | {perSecond[true]:0} |");
}

async Task<List<double>> Measure(Func<string, string, Task> call)
{
    var samples = new List<double>();
    for (var round = 0; round < WarmUp + Rounds; round++)
    {
        foreach (var (name, source) in templates)
        {
            var start = Stopwatch.GetTimestamp();
            await call(source, name);
            if (round >= WarmUp) samples.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
        }
    }
    return samples;
}

static double Median(List<double> samples) => Percentile(samples, 0.5);

static double Percentile(List<double> samples, double p)
{
    var sorted = samples.Order().ToArray();
    return sorted[(int)Math.Min(sorted.Length - 1, Math.Floor(p * sorted.Length))];
}

static string Summary(List<double> samples, string format = "0.00") =>
    $"{Median(samples).ToString(format, CultureInfo.InvariantCulture)} / {Percentile(samples, 0.95).ToString(format, CultureInfo.InvariantCulture)}";

static string RuntimeInformationLine() =>
    $"{System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription}, {System.Runtime.InteropServices.RuntimeInformation.OSDescription} {System.Runtime.InteropServices.RuntimeInformation.OSArchitecture}, {Environment.ProcessorCount} cores";

static string FindRepo()
{
    for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        if (File.Exists(Path.Combine(dir.FullName, "dist", "cli.mjs")) && Directory.Exists(Path.Combine(dir.FullName, "dotnet")))
            return dir.FullName;
    throw new InvalidOperationException("Run `npm run build` in the repo first: no dist/cli.mjs above " + AppContext.BaseDirectory);
}

/// <summary>The protocol with nothing around it: write a line, read a line.</summary>
sealed class RawServe : IDisposable
{
    readonly Process _process;
    long _id;

    RawServe(Process process) => _process = process;

    public static RawServe Start(string cli, string config, string repo)
    {
        var info = new ProcessStartInfo("node", [cli, "serve", "--config", config])
        {
            WorkingDirectory = repo,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            StandardInputEncoding = new UTF8Encoding(false),
        };
        var process = Process.Start(info)!;
        process.StandardOutput.ReadLine(); // ready
        return new RawServe(process);
    }

    public async Task Transform(string source, string name, bool html)
    {
        var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            writer.WriteStartObject();
            writer.WriteNumber("id", ++_id);
            writer.WriteString("source", source);
            writer.WriteString("filename", name);
            if (html) writer.WriteBoolean("html", true);
            writer.WriteEndObject();
        }
        buffer.WriteByte((byte)'\n');
        await _process.StandardInput.BaseStream.WriteAsync(buffer.GetBuffer().AsMemory(0, (int)buffer.Length));
        await _process.StandardInput.BaseStream.FlushAsync();
        var line = await _process.StandardOutput.ReadLineAsync();
        using var response = JsonDocument.Parse(line!);
        if (!response.RootElement.GetProperty("ok").GetBoolean()) throw new InvalidOperationException(line);
    }

    public void Dispose()
    {
        _process.StandardInput.Close();
        _process.WaitForExit();
        _process.Dispose();
    }
}
