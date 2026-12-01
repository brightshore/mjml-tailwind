using System.Globalization;

namespace MjmlTailwind.Tests;

public sealed class ConcurrencyTests
{
    static string Hex(int i) => (0x100000 + i * 7919).ToString("x6", CultureInfo.InvariantCulture);

    [Theory]
    [InlineData(1, false)]
    [InlineData(3, false)]
    [InlineData(2, true)]
    public async Task Answers_many_concurrent_calls_each_with_its_own_result(int poolSize, bool cache)
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => { o.PoolSize = poolSize; o.CacheEnabled = cache; }));
        // 300 calls over 100 distinct templates, all in flight at once, a few rendering HTML.
        var calls = Enumerable.Range(0, 300).Select(i => (Color: Hex(i % 100), Html: i % 50 == 0)).ToArray();
        var results = await Task.WhenAll(calls.Select(c => Task.Run(() =>
            client.TransformAsync(Repo.Section($"bg-[#{c.Color}]", c.Color), new TransformOptions { Html = c.Html }))));

        for (var i = 0; i < calls.Length; i++)
        {
            Assert.True(results[i].Ok);
            if (calls[i].Html) Assert.Contains($"background:#{calls[i].Color}", results[i].Html, StringComparison.Ordinal);
            else Assert.Contains($"background-color=\"#{calls[i].Color}\"", results[i].Mjml, StringComparison.Ordinal);
        }
        if (cache) Assert.Equal(calls.Distinct().Count(), client.RequestsSent);
        if (poolSize > 1) Assert.Equal(poolSize, client.Processes.Count);
    }

    [Fact]
    public async Task Caches_by_source_filename_and_html()
    {
        await using var client = new MjmlTailwindClient(Repo.Options());
        var source = Repo.Section("bg-red-500");

        var first = await client.TransformAsync(source);
        var again = await client.TransformAsync(source);
        Assert.Same(first, again);
        Assert.Equal(1, client.RequestsSent);

        await client.TransformAsync(source, new TransformOptions { Filename = "a.mjml" });
        await client.TransformAsync(source, new TransformOptions { Html = true });
        await client.TransformAsync(Repo.Section("bg-red-600"));
        Assert.Equal(4, client.RequestsSent);
        await client.TransformAsync(source, new TransformOptions { Filename = "a.mjml" });
        Assert.Equal(4, client.RequestsSent);

        await using var uncached = new MjmlTailwindClient(Repo.Options(o => o.CacheEnabled = false));
        await uncached.TransformAsync(source);
        await uncached.TransformAsync(source);
        Assert.Equal(2, uncached.RequestsSent);
    }

    [Fact]
    public async Task Evicts_the_least_recently_used()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CacheCapacity = 2));
        string a = Repo.Section("bg-red-500"), b = Repo.Section("bg-red-600"), c = Repo.Section("bg-red-700");
        await client.TransformAsync(a);
        await client.TransformAsync(b);
        await client.TransformAsync(a); // a is now the most recent
        await client.TransformAsync(c); // evicts b
        Assert.Equal(3, client.RequestsSent);
        await client.TransformAsync(a);
        Assert.Equal(3, client.RequestsSent);
        await client.TransformAsync(b);
        Assert.Equal(4, client.RequestsSent);
        Assert.Equal(2, client.CachedCount);
    }

    [Fact]
    public async Task Concurrent_identical_calls_share_one_request()
    {
        await using var client = new MjmlTailwindClient(Repo.Options());
        await client.StartAsync();
        // HTML, so the first request loads mjml and is slow: every call joins it while it's in flight.
        var source = Repo.Section("bg-blue-500");
        var calls = Enumerable.Range(0, 50).Select(_ => client.TransformAsync(source, new TransformOptions { Html = true })).ToArray();
        var results = await Task.WhenAll(calls);
        Assert.Equal(1, client.RequestsSent);
        Assert.All(results, r => Assert.Same(results[0], r));
        Assert.Contains("background:#3080ff", results[0].Html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_caller_cancelling_a_shared_request_doesnt_cancel_it_for_the_others()
    {
        await using var client = new MjmlTailwindClient(Repo.Options());
        await client.StartAsync();
        var source = Repo.Section("bg-green-500");
        using var cancel = new CancellationTokenSource();
        var cancelled = client.TransformAsync(source, new TransformOptions { Html = true }, cancel.Token);
        var waiting = client.TransformAsync(source, new TransformOptions { Html = true });
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        Assert.True((await waiting).Ok);
        Assert.Equal(1, client.RequestsSent);
    }

    [Fact]
    public async Task When_every_caller_cancels_the_shared_request_is_cancelled_too()
    {
        await using var client = new MjmlTailwindClient(Repo.Options());
        await client.StartAsync();
        var process = Assert.Single(client.Processes);
        var source = Repo.Section("bg-purple-500");

        var slow = client.TransformAsync(Repo.Section("bg-red-500"), new TransformOptions { Html = true });
        using var cancel = new CancellationTokenSource();
        var first = client.TransformAsync(source, cancellationToken: cancel.Token);
        var second = client.TransformAsync(source, cancellationToken: cancel.Token);
        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => second);

        // Nothing was cached for it: the next caller starts a request of its own.
        Assert.True((await client.TransformAsync(source)).Ok);
        Assert.True((await slow).Ok);
        Assert.Equal(3, client.RequestsSent);
        Assert.Equal(1, process.Discarded);
    }

    [Fact]
    public async Task Cancelling_mid_flight_discards_the_late_response_and_later_calls_pair_correctly()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CacheEnabled = false));
        await client.StartAsync();
        var process = Assert.Single(client.Processes);

        // The first HTML render loads mjml, so everything sent after it waits in the process's queue.
        var slow = client.TransformAsync(Repo.Section("bg-red-500"), new TransformOptions { Html = true });
        using var cancel = new CancellationTokenSource();
        var cancelled = client.TransformAsync(Repo.Section("bg-blue-500"), cancellationToken: cancel.Token);
        var after = client.TransformAsync(Repo.Section("bg-green-500"));
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        Assert.False(slow.IsCompleted, "the cancelled call should stop waiting before the slow one ahead of it is answered");
        Assert.Contains("background:#fb2c36", (await slow).Html, StringComparison.Ordinal);
        Assert.Contains("background-color=\"#00c758\"", (await after).Mjml, StringComparison.Ordinal);
        Assert.Equal(1, process.Discarded);
        Assert.Contains("background-color=\"#f99c00\"", (await client.TransformAsync(Repo.Section("bg-amber-500"))).Mjml, StringComparison.Ordinal);
        Assert.Same(process, Assert.Single(client.Processes));
    }

    [Fact]
    public async Task Cancelling_during_a_large_write_keeps_the_line_whole()
    {
        await using var client = new MjmlTailwindClient(Repo.Options(o => o.CacheEnabled = false));
        await client.StartAsync();
        var process = Assert.Single(client.Processes);

        // Close to the 8 MiB limit: far more than a pipe holds, so the write is still going when cancelled.
        var large = $"<mjml><mj-body><mj-raw><!-- {new string('x', 8 * 1024 * 1024 - 200)} --></mj-raw></mj-body></mjml>";
        using var cancel = new CancellationTokenSource();
        var cancelled = client.TransformAsync(large, cancellationToken: cancel.Token);
        var next = client.TransformAsync(Repo.Section("bg-pink-500"));
        Assert.True(process.Writing, "the large line should still be going into the pipe");
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        Assert.False(next.IsCompleted);
        Assert.Contains("background-color=\"#f6339a\"", (await next).Mjml, StringComparison.Ordinal);
        Assert.Equal(1, process.Discarded);
        Assert.Equal(2, process.Answered);
        Assert.True(process.IsAlive);
    }
}
