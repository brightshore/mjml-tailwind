// Warm per-template latency with BenchmarkDotNet: one template (examples/card.mjml, theme config)
// through each long-lived host, transform only and transform + MJML 6 render.
//
//   dotnet run -c Release --project Bench -- --filter '*'
//   MTW_BENCH_HOSTS=sidecar,jering dotnet run -c Release --project Bench -- --filter '*'
//
// Every run covers both Render values; MTW_BENCH_HOSTS picks the hosts (all four take more than a
// minute, so README.md runs them two at a time). The CLI-per-call host is left out: its ~60 ms
// process spawn is measured by the Stopwatch harness.

using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Running;
using BenchmarkDotNet.Toolchains.InProcess.NoEmit;
using Hosts;

var config = DefaultConfig.Instance
    .AddJob(Job.Default
        .WithWarmupCount(3)
        .WithIterationCount(15)
        .WithToolchain(InProcessNoEmitToolchain.Instance))
    .WithOptions(ConfigOptions.DisableOptimizationsValidator);
BenchmarkSwitcher.FromAssembly(typeof(HostBench).Assembly).Run(args, config);

[MemoryDiagnoser]
public class HostBench
{
    IMjmlTailwindHost _host = null!;
    string _card = null!;

    [ParamsSource(nameof(Hosts))]
    public string Host { get; set; } = "";

    /// <summary>MTW_BENCH_HOSTS=clearscript,sidecar narrows the run.</summary>
    public static IEnumerable<string> Hosts() =>
        (Environment.GetEnvironmentVariable("MTW_BENCH_HOSTS") ?? "sidecar,jering,clearscript,bun-native").Split(',');

    [Params(false, true)]
    public bool Render { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        var card = Case.Load().First(c => c.Config == "theme" && c.Name == "card");
        _card = card.Source;
        _host = HostFactory.Create(Host, Render);
        _host.StartAsync(card.FullConfigPath).GetAwaiter().GetResult();
    }

    [Benchmark]
    public async Task<string> Card() => (await _host.TransformAsync(_card, Render)).Mjml;

    [GlobalCleanup]
    public void Cleanup() => _host.DisposeAsync().AsTask().GetAwaiter().GetResult();
}
