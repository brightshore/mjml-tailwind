using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using MjmlTailwind.Internal;

namespace MjmlTailwind.Tests;

public sealed class FallbackTests
{
    [Fact]
    public async Task Falls_back_to_the_one_off_CLI_when_serve_cant_start()
    {
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(
            Repo.Options(o => { o.CliPath = Fakes.OldCli; o.ConfigPath = "examples/mjml-tailwind.config.json"; o.FallbackToCli = true; }), logger);

        var file = "examples/card.mjml";
        var source = await File.ReadAllTextAsync(Path.Combine(Repo.Root, file));
        var expected = Repo.RunCli(["-c", "examples/mjml-tailwind.config.json"], source);
        var result = await client.TransformAsync(source, new TransformOptions { Filename = file });
        Assert.True(client.IsFallback);
        Assert.True(result.Ok);
        Assert.Equal(expected.Stdout, result.Mjml);
        Assert.Equal(expected.Stderr.TrimEnd().Replace("<stdin>", file, StringComparison.Ordinal), string.Join('\n', result.Diagnostics));

        // Through the same cache, keyed with the version `--version` reports.
        Assert.Same(result, await client.TransformAsync(source, new TransformOptions { Filename = file }));
        Assert.Equal(Repo.RunCli(["--version"]).Stdout.Trim(), client.CliVersion);

        var html = await client.TransformAsync(source, new TransformOptions { Filename = file, Html = true });
        Assert.Equal(Repo.RunCli(["-c", "examples/mjml-tailwind.config.json", "--html"], source).Stdout, html.Html);

        var failed = await client.TransformAsync("<mjml><mj-body><mj-text class=\"text-nope\">x</mj-text></mj-body></mjml>", new TransformOptions { Filename = "bad.mjml" });
        Assert.False(failed.Ok);
        Assert.Null(failed.Mjml); // the CLI prints nothing when it fails
        var unknown = Assert.Single(failed.Diagnostics);
        Assert.Equal((DiagnosticSeverity.Error, "unknown-class", "bad.mjml"), (unknown.Severity, unknown.Code, unknown.Filename));

        Assert.Equal(1, logger.Count("FallingBack")); // warned once, however many calls
        Assert.Equal(3, client.RequestsSent);
    }

    [Fact]
    public async Task With_fallback_a_missing_cli_is_used_once_it_exists()
    {
        var dir = Directory.CreateTempSubdirectory("mjml-tailwind-later-").FullName;
        var cli = Path.Combine(dir, "cli.mjs");
        var logger = new TestLogger<MjmlTailwindClient>();
        try
        {
            await using var client = new MjmlTailwindClient(Repo.Options(o => { o.CliPath = cli; o.FallbackToCli = true; }), logger);
            await client.StartAsync(); // serve can't start, so the fallback takes over
            Assert.True(client.IsFallback);
            Assert.Equal(1, logger.Count("FallingBack"));

            var source = Repo.Section("bg-white");
            var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync(source));
            Assert.Contains("doesn't exist", Assert.IsType<MjmlTailwindStartException>(error.InnerException).Message, StringComparison.Ordinal);

            Fakes.InstallCliAt(cli);
            var result = await client.TransformAsync(source);
            Assert.True(result.Ok);
            Assert.Equal(Repo.RunCli([], source).Stdout, result.Mjml);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task Without_fallback_an_old_cli_is_an_error()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CliPath = Fakes.OldCli));
        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync("<mjml/>"));
        var start = Assert.IsType<MjmlTailwindStartException>(error.InnerException);
        Assert.Contains("0.2.0 or later", start.Message, StringComparison.Ordinal);
        Assert.Contains("ENOENT", start.Stderr, StringComparison.Ordinal);
        Assert.False(client.IsFallback);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Cancelling_a_fallback_call_kills_its_process(bool cache)
    {
        var hanging = Fakes.Script("hanging-cli", """
            if (process.argv[2] === 'serve') process.exit(1);
            if (process.argv[2] === '--version') { console.log('0.1.0'); process.exit(0); }
            setInterval(() => {}, 1000);
            """);
        var started = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnStarted(Process process)
        {
            var arguments = process.StartInfo.ArgumentList;
            if (arguments.Contains(hanging) && !arguments.Contains("serve") && !arguments.Contains("--version")) started.TrySetResult(process.Id);
        }
        ChildProcesses.Started += OnStarted;
        try
        {
            await using var client = new MjmlTailwindClient(Repo.Options(o => { o.CliPath = hanging; o.FallbackToCli = true; o.CacheEnabled = cache; }));
            using var cancel = new CancellationTokenSource();
            var call = client.TransformAsync("<mjml/>", cancellationToken: cancel.Token);
            var pid = await started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            await cancel.CancelAsync();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call);
            // Uncached, the call owns the process: it's gone by the time the call returns. Cached, the
            // call only stopped waiting, and the shared request it abandoned ends the process just after.
            Assert.True(await ProcessCheck.GoneAsync(pid, cache ? TimeSpan.FromSeconds(5) : TimeSpan.Zero), $"pid {pid} is still running");
        }
        finally
        {
            ChildProcesses.Started -= OnStarted;
        }
    }

    [Fact]
    public async Task Registers_with_dependency_injection()
    {
        var services = new ServiceCollection().AddSingleton(typeof(ILogger<>), typeof(TestLogger<>)).AddMjmlTailwind(o => { o.CliPath = Repo.Cli; o.WorkingDirectory = Repo.Root; });
        int pid;
        await using (var provider = services.BuildServiceProvider())
        {
            var client = provider.GetRequiredService<IMjmlTailwindClient>();
            Assert.Same(provider.GetRequiredService<MjmlTailwindClient>(), client);
            Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
            pid = Assert.Single(((MjmlTailwindClient)client).Processes).Pid;
        }
        Assert.True(await ProcessCheck.GoneAsync(pid, TimeSpan.Zero), "disposing the container should stop the process");
    }
}
