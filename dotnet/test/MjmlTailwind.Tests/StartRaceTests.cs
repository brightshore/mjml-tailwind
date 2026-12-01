using MjmlTailwind.Internal;

namespace MjmlTailwind.Tests;

/// <summary>
/// A process can fail between becoming ready and being published as its slot's current process: its
/// failure callback then finds another process current. These tests hold that window open on every
/// start: the hook waits for the process to have ended, which happens only after its failure
/// callback has run, and only then lets the worker publish it.
/// </summary>
public sealed class StartRaceTests
{
    const string Ready = "JSON.stringify({ ready: true, version: '0.0.0-fake', protocol: 1, maxRequestBytes: 8388608 }) + '\\n'";

    /// <summary>`serve` prints its ready line and exits at once; anything else runs the real CLI.</summary>
    static readonly string DiesWhenReady = Fakes.Script("dies-when-ready", $$"""
        if (process.argv[2] === 'serve') process.stdout.write({{Ready}}, () => process.exit(3));
        else await import({{System.Text.Json.JsonSerializer.Serialize(new Uri(Repo.Cli).AbsoluteUri)}});
        """);

    static Func<ServeProcess, Task> HoldUntilEnded(Func<int, bool>? which, Action<ServeProcess>? seen = null)
    {
        var starts = 0;
        return async process =>
        {
            var start = Interlocked.Increment(ref starts);
            if (which is not null && !which(start)) return;
            await process.Ended.WaitAsync(TimeSpan.FromSeconds(10));
            seen?.Invoke(process);
        };
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public async Task A_process_that_dies_before_it_is_published_still_counts_once_and_gives_up(int run)
    {
        var logger = new TestLogger<MjmlTailwindClient>();
        var heldOpen = 0;
        await using var client = new MjmlTailwindClient(
            Repo.Options(o => { o.CliPath = DiesWhenReady; o.MaxRestartAttempts = 2; o.RestartDelay = TimeSpan.FromMilliseconds(10); }), logger)
        {
            BeforePublishForTest = HoldUntilEnded(null, process =>
            {
                Assert.False(process.IsAlive);
                Interlocked.Increment(ref heldOpen);
            }),
        };

        // Waits through each restart until the slot gives up, as every process dies before it's published.
        var error = await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.StartAsync().WaitAsync(TimeSpan.FromSeconds(10)));
        Assert.Contains("failed 3 times in a row", error.Message, StringComparison.Ordinal);
        Assert.Contains("code 3", error.Message, StringComparison.Ordinal);
        // Each failure counted once: three starts, two restarts, one give-up.
        Assert.Equal(3, heldOpen);
        Assert.Equal(2, logger.Count("Restarting"));
        Assert.Equal(1, logger.Count("GaveUp"));
        Assert.Equal(3, logger.Count("Exited"));
        await Assert.ThrowsAsync<MjmlTailwindUnavailableException>(() => client.TransformAsync("<mjml/>"));
        Assert.Empty(client.Processes);
        Assert.True(run > 0);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public async Task A_process_that_dies_before_it_is_published_is_restarted_and_the_slot_recovers(int run)
    {
        // The first `serve` dies as soon as it's ready; the next one is the real thing.
        var marker = Path.Combine(Path.GetTempPath(), $"mjml-tailwind-race-{Guid.NewGuid():N}");
        var flaky = Fakes.Script($"dies-first-{run}-{Guid.NewGuid():N}", $$"""
            import { existsSync, writeFileSync } from 'node:fs';
            const marker = {{System.Text.Json.JsonSerializer.Serialize(marker)}};
            if (process.argv[2] === 'serve' && !existsSync(marker)) {
              writeFileSync(marker, '');
              process.stdout.write({{Ready}}, () => process.exit(3));
            } else await import({{System.Text.Json.JsonSerializer.Serialize(new Uri(Repo.Cli).AbsoluteUri)}});
            """);
        var logger = new TestLogger<MjmlTailwindClient>();
        try
        {
            await using var client = new MjmlTailwindClient(
                Repo.Options(o => { o.CliPath = flaky; o.RestartDelay = TimeSpan.FromMilliseconds(10); }), logger)
            {
                BeforePublishForTest = HoldUntilEnded(start => start == 1),
            };

            await client.StartAsync().WaitAsync(TimeSpan.FromSeconds(10));
            var result = await client.TransformAsync(Repo.Section("bg-white"));
            Assert.True(result.Ok);
            Assert.True(Assert.Single(client.Processes).IsAlive);
            Assert.Equal(1, logger.Count("Restarting"));
            Assert.Equal(0, logger.Count("GaveUp"));
        }
        finally
        {
            File.Delete(marker);
        }
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public async Task A_process_that_dies_before_it_is_published_leads_to_the_fallback_when_enabled(int run)
    {
        var logger = new TestLogger<MjmlTailwindClient>();
        await using var client = new MjmlTailwindClient(
            Repo.Options(o => { o.CliPath = DiesWhenReady; o.MaxRestartAttempts = 1; o.RestartDelay = TimeSpan.FromMilliseconds(10); o.FallbackToCli = true; }), logger)
        {
            BeforePublishForTest = HoldUntilEnded(null),
        };

        await client.StartAsync().WaitAsync(TimeSpan.FromSeconds(10)); // returns once the fallback has taken over
        Assert.True(client.IsFallback);
        var source = Repo.Section("bg-white");
        var result = await client.TransformAsync(source);
        Assert.True(result.Ok);
        Assert.Equal(Repo.RunCli([], source).Stdout, result.Mjml);
        Assert.Equal(1, logger.Count("FallingBack"));
        Assert.Equal(1, logger.Count("GaveUp"));
        Assert.True(run > 0);
    }
}
