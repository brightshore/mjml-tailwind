using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Hosts;

/// <summary>
/// Approach 2: one long-lived Node process (js/sidecar.mjs) that compiled the Tailwind design once,
/// spoken to with newline-delimited JSON over stdin/stdout. Requests are multiplexed by id, so
/// many callers share one process; Node runs them on its one thread.
/// </summary>
public sealed class SidecarHost : IMjmlTailwindHost
{
    static readonly UTF8Encoding Utf8 = new(false);
    readonly ConcurrentDictionary<long, TaskCompletionSource<HostResult>> _pending = new();
    readonly SemaphoreSlim _writeLock = new(1, 1);
    readonly string _script;
    Process? _process;
    Task? _reader;
    long _nextId;
    bool _closed;

    public SidecarHost(string? script = null, string name = "sidecar")
    {
        _script = script ?? Path.Combine(Paths.Js, "sidecar.mjs");
        Name = name;
    }

    public string Name { get; }
    public IReadOnlyCollection<int> ChildPids => _process is { HasExited: false } p ? [p.Id] : [];

    public async Task StartAsync(string? configPath, CancellationToken ct = default)
    {
        // A single-file binary (Bun --compile, Node SEA) is the script itself; otherwise run it with node.
        var isBinary = !_script.EndsWith(".mjs") && !_script.EndsWith(".js");
        var psi = new ProcessStartInfo(isBinary ? _script : Paths.Node)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = false,
            UseShellExecute = false,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
        };
        if (!isBinary) psi.ArgumentList.Add(_script);
        if (configPath != null) psi.ArgumentList.Add(configPath);
        _process = Process.Start(psi)!;

        var ready = await _process.StandardOutput.ReadLineAsync(ct)
            ?? throw new InvalidOperationException("The sidecar exited before it was ready.");
        var hello = JsonSerializer.Deserialize(ready, HostsJson.Default.SidecarResponse);
        if (hello?.Ready != true) throw new InvalidOperationException($"Unexpected first line from the sidecar: {ready}");
        _reader = Task.Run(ReadLoop, CancellationToken.None);
    }

    async Task ReadLoop()
    {
        var stdout = _process!.StandardOutput;
        try
        {
            while (await stdout.ReadLineAsync() is { } line)
            {
                var response = JsonSerializer.Deserialize(line, HostsJson.Default.SidecarResponse)!;
                // id -1: the sidecar couldn't parse a request line, so the stream is out of step.
                if (response.Id == -1) break;
                if (!_pending.TryRemove(response.Id, out var tcs)) continue;
                tcs.TrySetResult(new HostResult
                {
                    Mjml = response.Mjml ?? "",
                    Diagnostics = response.Diagnostics ?? [],
                    Failed = response.Failed,
                    Html = response.Html,
                    Error = response.Error,
                });
            }
        }
        catch (Exception e) when (e is JsonException or IOException)
        {
            // A line that isn't a response, or a broken pipe: the protocol is lost, so stop reading and
            // fail what is pending (below) rather than let the exception escape into DisposeAsync.
        }
        finally
        {
            // The process ended, or the protocol is lost: nothing pending will ever be answered.
            Abort();
        }
    }

    /// <summary>
    /// Ends the protocol: marks the host closed, stops the sidecar if it is still running, and fails
    /// every pending request. TransformAsync checks _closed after registering, so a request that
    /// arrives later fails too.
    /// </summary>
    void Abort()
    {
        Volatile.Write(ref _closed, true);
        try { _process!.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }
        foreach (var id in _pending.Keys)
            if (_pending.TryRemove(id, out var tcs))
                tcs.TrySetException(new IOException("The mjml-tailwind sidecar exited."));
    }

    public async Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default)
    {
        var id = Interlocked.Increment(ref _nextId);
        var tcs = new TaskCompletionSource<HostResult>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        if (Volatile.Read(ref _closed))
        {
            _pending.TryRemove(id, out _);
            throw new IOException("The mjml-tailwind sidecar exited.");
        }
        using var cancel = ct.Register(() => { if (_pending.TryRemove(id, out var t)) t.TrySetCanceled(ct); });
        var line = JsonSerializer.Serialize(new SidecarRequest { Id = id, Source = source, Html = html }, HostsJson.Default.SidecarRequest);
        try
        {
            await _writeLock.WaitAsync(ct);
        }
        catch (OperationCanceledException e)
        {
            // Cancelled before writing: nothing reached the sidecar, so only this request is gone.
            if (_pending.TryRemove(id, out var orphan)) orphan.TrySetCanceled(e.CancellationToken);
            throw;
        }
        try
        {
            // Once a write starts it isn't cancelled: a request cut off mid-line would corrupt the
            // next one. Cancellation still ends the wait for the response, below.
            await _process!.StandardInput.WriteLineAsync(line.AsMemory(), CancellationToken.None);
            await _process.StandardInput.FlushAsync(CancellationToken.None);
        }
        catch (Exception)
        {
            // The pipe broke partway: part of a line may be in it, so the protocol can't go on.
            Abort();
            throw;
        }
        finally
        {
            _writeLock.Release();
        }
        return await tcs.Task;
    }

    public async ValueTask DisposeAsync()
    {
        if (_process is null) return;
        try
        {
            _process.StandardInput.Close(); // the sidecar exits when its stdin closes
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await _process.WaitForExitAsync(cts.Token);
        }
        catch (Exception e) when (e is OperationCanceledException or IOException)
        {
            // It didn't exit in time, or its stdin was already broken (Abort killed it).
            try { _process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }
        }
        if (_reader != null) await _reader;
        _process.Dispose();
    }
}

/// <summary>Several sidecars, round-robin: uses more than one core, at one Node process each.</summary>
public sealed class SidecarPool(int size, Func<SidecarHost>? factory = null) : IMjmlTailwindHost
{
    readonly SidecarHost[] _hosts = Enumerable.Range(0, size).Select(_ => factory?.Invoke() ?? new SidecarHost()).ToArray();
    int _next;

    public string Name => $"{_hosts[0].Name}-pool{size}";
    public IReadOnlyCollection<int> ChildPids => _hosts.SelectMany(h => h.ChildPids).ToArray();

    public Task StartAsync(string? configPath, CancellationToken ct = default) =>
        Task.WhenAll(_hosts.Select(h => h.StartAsync(configPath, ct)));

    public Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default) =>
        _hosts[(int)((uint)Interlocked.Increment(ref _next) % (uint)_hosts.Length)].TransformAsync(source, html, ct);

    public async ValueTask DisposeAsync()
    {
        foreach (var h in _hosts) await h.DisposeAsync();
    }
}
