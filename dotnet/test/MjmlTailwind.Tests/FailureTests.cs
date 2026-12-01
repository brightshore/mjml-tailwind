using System.Diagnostics;
using MjmlTailwind.Internal;

namespace MjmlTailwind.Tests;

public sealed class FailureTests
{
    static readonly TimeSpan Fast = TimeSpan.FromSeconds(5);

    const string Ready = "JSON.stringify({ ready: true, version: '0.0.0-fake', protocol: 1, maxRequestBytes: 8388608 }) + '\\n'";

    [Fact]
    public async Task A_killed_process_fails_its_pending_calls_at_once_then_restarts()
    {
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(Repo.Options(o => { o.CacheEnabled = false; o.RestartDelay = TimeSpan.FromMilliseconds(500); }), logger);
        await client.StartAsync();
        var process = Assert.Single(client.Processes);

        var pending = new[]
        {
            client.TransformAsync(Repo.Section("bg-red-500"), new TransformOptions { Html = true }),
            client.TransformAsync(Repo.Section("bg-blue-500")),
            client.TransformAsync(Repo.Section("bg-green-500")),
        };
        process.KillForTest();

        foreach (var call in pending)
        {
            var error = await Assert.ThrowsAsync<MjmlTailwindProcessExitedException>(() => call.WaitAsync(Fast));
            Assert.Contains($"pid {process.Pid}", error.Message, StringComparison.Ordinal);
        }
        // Until the restart, calls fail at once instead of waiting for it.
        var unavailable = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync(Repo.Section("bg-white")).WaitAsync(Fast));
        Assert.IsType<MjmlTailwindProcessExitedException>(unavailable.InnerException);

        await client.StartAsync().WaitAsync(Fast);
        var restarted = Assert.Single(client.Processes);
        Assert.NotEqual(process.Pid, restarted.Pid);
        Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
        Assert.Equal(1, logger.Count("Restarting"));
        Assert.True(await ProcessCheck.GoneAsync(process.Pid, Fast));
    }

    [Fact]
    public async Task With_a_pool_a_dead_process_leaves_the_others_serving()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => { o.PoolSize = 2; o.CacheEnabled = false; o.RestartDelay = TimeSpan.FromSeconds(30); }));
        await client.StartAsync();
        var dead = client.Processes[0];
        dead.KillForTest();
        await dead.Ended.WaitAsync(Fast);
        for (var i = 0; i < 5; i++) Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
        Assert.Single(client.Processes);
    }

    [Fact]
    public async Task Gives_up_after_the_restart_cap_with_growing_delays()
    {
        // Ready, then gone: every start succeeds and every process dies before answering anything.
        var crashing = Fakes.Script("crashing", $"process.stdout.write({Ready}, () => process.exit(3));");
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(
            Repo.Options(o => { o.CliPath = crashing; o.MaxRestartAttempts = 2; o.RestartDelay = TimeSpan.FromMilliseconds(10); }), logger);
        await client.StartAsync();

        await logger.WaitForAsync("GaveUp");
        var delays = logger.Entries.Where(e => e.Id.Name == "Restarting").Select(e => e.Message).ToArray();
        Assert.Equal(2, delays.Length);
        Assert.Contains("00:00:00.0100000", delays[0], StringComparison.Ordinal);
        Assert.Contains("00:00:00.0200000", delays[1], StringComparison.Ordinal);
        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync("<mjml/>"));
        Assert.Contains("won't be restarted", error.Message, StringComparison.Ordinal);
        Assert.Contains("code 3", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Refuses_a_protocol_version_it_doesnt_know()
    {
        var future = Fakes.Script("protocol-2",
            "process.stdout.write(JSON.stringify({ ready: true, version: '9.0.0', protocol: 2, maxRequestBytes: 8388608 }) + '\\n');\nprocess.stdin.resume();");
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CliPath = future), logger);

        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync("<mjml/>"));
        var protocol = Assert.IsType<MjmlTailwindProtocolException>(error.InnerException);
        Assert.Contains("speaks protocol 2", protocol.Message, StringComparison.Ordinal);
        Assert.Contains("only knows protocol 1", protocol.Message, StringComparison.Ordinal);
        Assert.Equal(0, logger.Count("Restarting")); // a restart wouldn't change the version
        await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.StartAsync());
    }

    [Fact]
    public async Task A_response_with_the_wrong_id_is_a_protocol_error()
    {
        var wrong = Fakes.Script("wrong-id", $$"""
            import { createInterface } from 'node:readline';
            process.stdout.write({{Ready}});
            for await (const line of createInterface({ input: process.stdin })) {
              const { id } = JSON.parse(line);
              process.stdout.write(JSON.stringify({ id: id + 1000, ok: true, mjml: '', diagnostics: [] }) + '\n');
            }
            """);
        await using var client = new MjmlTailwindClient(Repo.Options(o => { o.CliPath = wrong; o.CacheEnabled = false; }));
        await client.StartAsync();
        var process = Assert.Single(client.Processes);

        var error = await Assert.ThrowsAsync<MjmlTailwindProtocolException>(() => client.TransformAsync("<mjml/>"));
        Assert.Contains("answered id 1001 when request 1 was the oldest waiting", error.Message, StringComparison.Ordinal);
        Assert.False(process.IsAlive);
        Assert.True(await ProcessCheck.GoneAsync(process.Pid, Fast));
    }

    [Fact]
    public async Task Reports_a_failed_start_with_its_stderr()
    {
        var dir = Directory.CreateTempSubdirectory("mjml-tailwind-broken-").FullName;
        var config = Path.Combine(dir, "broken.json");
        await File.WriteAllTextAsync(config, """{ "css": "@import \"./missing.css\";" }""");
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.ConfigPath = config), logger);

        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync("<mjml/>"));
        var start = Assert.IsType<MjmlTailwindStartException>(error.InnerException);
        Assert.Contains("exited with code 1 before it was ready", start.Message, StringComparison.Ordinal);
        Assert.Contains("missing.css", start.Stderr, StringComparison.Ordinal);
        Assert.Contains(logger.Entries, e => e.Id.Name == "Stderr" && e.Message.Contains("missing.css", StringComparison.Ordinal));
        Directory.Delete(dir, recursive: true);
    }

    [Fact]
    public async Task A_missing_cli_is_retried_and_the_client_recovers_once_it_exists()
    {
        var dir = Directory.CreateTempSubdirectory("mjml-tailwind-later-").FullName;
        var cli = Path.Combine(dir, "cli.mjs");
        var logger = new TestLogger<MjmlTailwindClient>();
        try
        {
            await using var client = new MjmlTailwindClient(Repo.Options(o =>
            {
                o.CliPath = cli;
                o.CacheEnabled = false;
                o.RestartDelay = TimeSpan.FromMilliseconds(20);
                o.MaxRestartDelay = TimeSpan.FromMilliseconds(100);
            }), logger);

            // Not there yet: a start failure like any other, reported as the docs say.
            var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.StartAsync());
            var start = Assert.IsType<MjmlTailwindStartException>(error.InnerException);
            Assert.Contains("doesn't exist", start.Message, StringComparison.Ordinal);
            await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync(Repo.Section("bg-white")));
            Assert.True(logger.Count("StartFailed") >= 1);

            // Installed later: a restart picks it up, and nothing remembered the failure.
            Fakes.InstallCliAt(cli);
            await client.WhenRunningForTest().WaitAsync(Fast);
            Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
            Assert.True(logger.Count("Restarting") >= 1);
            Assert.Equal(0, logger.Count("GaveUp"));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task Times_out_waiting_for_the_ready_line()
    {
        var silent = Fakes.Script("silent", "process.stdin.resume();");
        await using var client = new MjmlTailwindClient(Repo.Options(o => { o.CliPath = silent; o.StartupTimeout = TimeSpan.FromMilliseconds(500); }));
        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.StartAsync());
        Assert.Contains("didn't print its ready line within 0.5 s", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Keeps_requests_within_the_8_MiB_limit_on_the_client()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CacheEnabled = false));
        await client.StartAsync();
        var process = Assert.Single(client.Processes);
        Assert.Equal(8 * 1024 * 1024, process.MaxRequestBytes);

        var tooLong = await client.TransformAsync(new string('x', 8 * 1024 * 1024 + 1));
        Assert.Equal(TransformErrorCode.RequestTooLarge, tooLong.Error?.Code);
        Assert.Equal("request-too-large", tooLong.Error?.CodeName);
        Assert.False(tooLong.Ok);
        // Short enough as text, but every quote doubles on the wire.
        var escaped = await client.TransformAsync(new string('"', 4 * 1024 * 1024 + 1));
        Assert.Equal(TransformErrorCode.RequestTooLarge, escaped.Error?.Code);

        Assert.Equal(0, process.Answered); // neither was sent
        Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
    }

    [Fact]
    public async Task Dispose_leaves_no_process_behind()
    {
        var client = new MjmlTailwindClient(Repo.Options(o => { o.PoolSize = 2; o.CacheEnabled = false; }));
        await client.StartAsync();
        var pids = client.Processes.Select(p => p.Pid).ToArray();
        Assert.Equal(2, pids.Length);
        var inFlight = Enumerable.Range(0, 10).Select(i => client.TransformAsync(Repo.Section("bg-white"), new TransformOptions { Html = i == 0 })).ToArray();

        await client.DisposeAsync();

        foreach (var pid in pids) Assert.True(await ProcessCheck.GoneAsync(pid, TimeSpan.Zero), $"pid {pid} is still running");
        // Nothing is left waiting: each call was answered before the process exited, or failed.
        await Task.WhenAll(inFlight.Select(t => t.ContinueWith(_ => { }, TaskScheduler.Default))).WaitAsync(Fast);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => client.TransformAsync("<mjml/>"));
    }

    [Fact]
    public async Task Processes_exit_when_the_dotnet_process_is_killed()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the probe lists its children with pgrep");
        var probe = Path.Combine(AppContext.BaseDirectory.Replace("MjmlTailwind.Tests", "MjmlTailwind.TestProbe", StringComparison.Ordinal), "MjmlTailwind.TestProbe.dll");
        var info = new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") { RedirectStandardOutput = true };
        info.ArgumentList.Add(probe);
        info.ArgumentList.Add(Repo.Cli);
        using var host = Process.Start(info)!;
        int[] pids;
        try
        {
            var line = await host.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(20));
            pids = line!.Split(',').Select(int.Parse).ToArray();
            Assert.Equal(2, pids.Length);
        }
        finally
        {
            host.Kill(); // SIGKILL: no .NET shutdown code runs
        }
        await host.WaitForExitAsync();
        // Their stdin closed with the killed process, so they exit by themselves.
        foreach (var pid in pids) Assert.True(await ProcessCheck.GoneAsync(pid, Fast), $"node pid {pid} outlived its .NET parent");
    }

    [Fact]
    public async Task Finds_the_cli_under_node_modules()
    {
        var app = Directory.CreateTempSubdirectory("mjml-tailwind-app-").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(app, "node_modules", ".bin"));
            Directory.CreateSymbolicLink(Path.Combine(app, "node_modules", "mjml-tailwind"), Repo.Root);
            await File.WriteAllTextAsync(Path.Combine(app, "node_modules", ".bin", "mjml-tailwind"), "");
            var command = CliCommand.Resolve(new MjmlTailwindOptions { WorkingDirectory = app });
            Assert.Equal(["node", Path.Combine(app, "node_modules", "mjml-tailwind", "dist", "cli.mjs")], [command.FileName, .. command.Arguments]);

            await using var client = new MjmlTailwindClient(new MjmlTailwindOptions { WorkingDirectory = app });
            Assert.True((await client.TransformAsync(Repo.Section("bg-white"))).Ok);
        }
        finally
        {
            Directory.Delete(app, recursive: true);
        }
    }
}
