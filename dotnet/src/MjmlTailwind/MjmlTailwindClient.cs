using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using MjmlTailwind.Internal;

namespace MjmlTailwind;

/// <summary>Rewrites Tailwind classes in MJML templates through mjml-tailwind. See <see cref="MjmlTailwindClient"/>.</summary>
public interface IMjmlTailwindClient
{
    /// <inheritdoc cref="MjmlTailwindClient.TransformAsync"/>
    Task<TransformResult> TransformAsync(string source, TransformOptions? options = null, CancellationToken cancellationToken = default);
}

/// <summary>
/// Runs mjml-tailwind for .NET: starts <c>mjml-tailwind serve</c> once (or a pool of them), keeps it
/// running, and sends it every template. Thread-safe: share one instance per configuration for the
/// life of the app, and dispose it on shutdown.
/// </summary>
public sealed class MjmlTailwindClient : IMjmlTailwindClient, IAsyncDisposable, IDisposable
{
    readonly MjmlTailwindOptions _options;
    readonly ILogger _logger;
    readonly string? _configPath;
    readonly ResultCache? _cache;
    readonly Dictionary<string, Flight> _inFlight = new(StringComparer.Ordinal);
    readonly CancellationTokenSource _disposing = new();
    readonly object _gate = new();
    ServeWorker[] _workers = [];
    Task? _started;
    CliFallback? _fallback;
    byte[]? _fingerprint;
    string? _version;
    int _nextWorker;
    long _requestsSent;
    int _disposed;

    /// <summary>Creates a client. Nothing starts until <see cref="StartAsync"/> or the first <see cref="TransformAsync"/>.</summary>
    /// <param name="options">Where the CLI is and how to run it. Copied: later changes don't apply.</param>
    /// <param name="logger">Gets the processes' stderr, starts, exits, restarts and the fallback warning.</param>
    public MjmlTailwindClient(MjmlTailwindOptions? options = null, ILogger<MjmlTailwindClient>? logger = null)
    {
        _options = (options ?? new MjmlTailwindOptions()).Validated();
        _logger = (ILogger?)logger ?? NullLogger.Instance;
        if (_options.ConfigPath is not null)
            _configPath = Path.GetFullPath(_options.ConfigPath, _options.WorkingDirectory is null ? Environment.CurrentDirectory : Path.GetFullPath(_options.WorkingDirectory));
        if (_options.CacheEnabled) _cache = new ResultCache(_options.CacheCapacity);
    }

    /// <summary>The CLI's version, from its ready line (or <c>--version</c> in fallback mode); null until started.</summary>
    public string? CliVersion => Volatile.Read(ref _version);

    /// <summary>Whether requests go to the one-off CLI because <c>serve</c> couldn't be used (see <see cref="MjmlTailwindOptions.FallbackToCli"/>).</summary>
    public bool IsFallback => Volatile.Read(ref _fallback) is not null;

    // For tests: what reached a process, and the processes themselves.
    internal long RequestsSent => Interlocked.Read(ref _requestsSent);
    internal IReadOnlyList<ServeProcess> Processes => _workers.Select(w => w.Current).OfType<ServeProcess>().ToArray();
    internal int CachedCount => _cache?.Count ?? 0;
    /// <summary>Handed to every worker as <see cref="ServeWorker.BeforePublish"/>. Set before the first call.</summary>
    internal Func<ServeProcess, Task>? BeforePublishForTest { get; set; }
    /// <summary>Completes when every slot has a process running, without the first-start shortcut <see cref="StartAsync"/> takes. For tests.</summary>
    internal Task WhenRunningForTest() => Task.WhenAll(_workers.Select(w => w.WhenRunning));

    /// <summary>
    /// Starts the processes, if they haven't started, and waits until every one is ready, through a
    /// restart in progress if there is one. Optional: the first <see cref="TransformAsync"/> starts
    /// them too. Throws <see cref="MjmlTailwindUnavailableException"/> when <c>serve</c> can't start
    /// and <see cref="MjmlTailwindOptions.FallbackToCli"/> is off.
    /// </summary>
    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        await EnsureStartedAsync(cancellationToken).ConfigureAwait(false);
        if (IsFallback) return;
        try
        {
            await Task.WhenAll(_workers.Select(w => w.WaitReadyAsync(cancellationToken))).ConfigureAwait(false);
        }
        catch (Exception e) when (IsFallback && e is not OperationCanceledException)
        {
            // The slots gave up and the fallback took over (disposing them as it did): it serves now.
        }
    }

    /// <summary>
    /// Rewrites one template. Template problems come back as <see cref="TransformResult.Diagnostics"/>
    /// and request problems as <see cref="TransformResult.Error"/>; failures of the process itself
    /// throw <see cref="MjmlTailwindException"/> subclasses. Cancelling stops this call waiting at once
    /// and never disturbs other calls.
    /// </summary>
    /// <param name="source">The MJML template, with Tailwind classes.</param>
    /// <param name="options">The filename for diagnostics, and whether to render HTML.</param>
    /// <param name="cancellationToken">Stops waiting for this call.</param>
    public async Task<TransformResult> TransformAsync(string source, TransformOptions? options = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(source);
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        cancellationToken.ThrowIfCancellationRequested();
        await EnsureStartedAsync(cancellationToken).ConfigureAwait(false);
        var filename = options?.Filename;
        var html = options?.Html ?? false;
        if (_cache is null) return await RunAsync(source, filename, html, cancellationToken).ConfigureAwait(false);

        var key = ResultCache.Key(await FingerprintAsync(cancellationToken).ConfigureAwait(false), source, filename, html);
        if (_cache.TryGet(key, out var cached)) return cached;

        // One request per key at a time: concurrent callers share it, and each stops waiting on its
        // own token. The shared request is cancelled only when every caller has stopped waiting.
        Flight flight;
        var owner = false;
        lock (_inFlight)
        {
            if (!_inFlight.TryGetValue(key, out flight!))
            {
                _inFlight[key] = flight = new Flight(_disposing.Token);
                owner = true;
            }
            flight.Waiters++;
        }
        if (owner) _ = FillAsync(key, flight, source, filename, html);
        try
        {
            return await flight.Result.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested && !flight.Result.Task.IsCompleted)
        {
            var abandon = false;
            lock (_inFlight)
            {
                if (--flight.Waiters == 0)
                {
                    // Nobody is waiting: stop the request, and let the next caller start afresh.
                    abandon = true;
                    if (_inFlight.TryGetValue(key, out var current) && current == flight) _inFlight.Remove(key);
                }
            }
            if (abandon)
            {
                try
                {
                    await flight.Cancel.CancelAsync().ConfigureAwait(false);
                }
                catch (ObjectDisposedException)
                {
                    // It finished meanwhile.
                }
            }
            throw;
        }
    }

    async Task FillAsync(string key, Flight flight, string source, string? filename, bool html)
    {
        try
        {
            // It may have been cached between the lookup and taking the in-flight entry.
            if (!_cache!.TryGet(key, out var result))
            {
                result = await RunAsync(source, filename, html, flight.Cancel.Token).ConfigureAwait(false);
                // Request errors aren't cached: mjml-missing, for one, ends when mjml is installed.
                if (result.Error is null) _cache.Set(key, result);
            }
            Finish(key, flight);
            flight.Result.TrySetResult(result);
        }
        catch (Exception e)
        {
            Finish(key, flight);
            if (e is OperationCanceledException canceled) flight.Result.TrySetCanceled(canceled.CancellationToken);
            else flight.Result.TrySetException(e);
            _ = flight.Result.Task.Exception; // every caller may have stopped waiting
        }
        finally
        {
            flight.Cancel.Dispose();
        }
    }

    void Finish(string key, Flight flight)
    {
        lock (_inFlight)
            if (_inFlight.TryGetValue(key, out var current) && current == flight) _inFlight.Remove(key);
    }

    /// <summary>One request shared by every concurrent caller with the same key.</summary>
    sealed class Flight(CancellationToken disposing)
    {
        public TaskCompletionSource<TransformResult> Result { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public CancellationTokenSource Cancel { get; } = CancellationTokenSource.CreateLinkedTokenSource(disposing);
        public int Waiters { get; set; }
    }

    async Task<TransformResult> RunAsync(string source, string? filename, bool html, CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _fallback) is { } fallback)
        {
            Interlocked.Increment(ref _requestsSent);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _disposing.Token);
            return await fallback.TransformAsync(source, filename, html, linked.Token).ConfigureAwait(false);
        }

        var process = PickProcess();
        if (process is null)
        {
            if (Volatile.Read(ref _fallback) is not null) return await RunAsync(source, filename, html, cancellationToken).ConfigureAwait(false);
            throw Unavailable();
        }
        Interlocked.Increment(ref _requestsSent);
        var response = await process.SendAsync(source, filename, html, cancellationToken).ConfigureAwait(false);
        return new TransformResult
        {
            Ok = response.Ok && response.Error is null,
            Mjml = response.Mjml,
            Html = response.Html,
            Diagnostics = response.Diagnostics ?? [],
            Error = response.Error is { } error ? TransformError.From(error.Code, error.Message) : null,
        };
    }

    /// <summary>The running process with the fewest requests waiting, taking turns among equals.</summary>
    ServeProcess? PickProcess()
    {
        var workers = _workers;
        if (workers.Length == 0) return null;
        var start = (int)((uint)Interlocked.Increment(ref _nextWorker) % (uint)workers.Length);
        ServeProcess? best = null;
        for (var i = 0; i < workers.Length; i++)
        {
            if (workers[(start + i) % workers.Length].Current is not { IsAlive: true } candidate) continue;
            if (best is null || candidate.Pending < best.Pending) best = candidate;
        }
        return best;
    }

    MjmlTailwindUnavailableException Unavailable()
    {
        foreach (var worker in _workers)
            if (worker.LastFailure is not null) return worker.Unavailable();
        return new MjmlTailwindUnavailableException("mjml-tailwind serve isn't running.");
    }

    Task EnsureStartedAsync(CancellationToken cancellationToken)
    {
        var started = Volatile.Read(ref _started);
        if (started is null)
        {
            lock (_gate)
            {
                // DisposeAsync reads _started under this lock: past it, nothing may start.
                ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
                started = _started ??= StartCoreAsync();
            }
        }
        return started.IsCompletedSuccessfully ? Task.CompletedTask : started.WaitAsync(cancellationToken);
    }

    /// <summary>Starts every process slot. Completes once each first start has finished, whatever its outcome; requests then go where they can.</summary>
    async Task StartCoreAsync()
    {
        var arguments = new List<string>();
        if (_configPath is not null) arguments.AddRange(["--config", _configPath]);
        if (_options.Strict) arguments.Add("--strict");
        if (!_options.AutoDark) arguments.Add("--no-auto-dark");

        // The CLI is resolved on every start, so one that is missing is an ordinary start failure:
        // it is retried with backoff, counts toward the cap, and can lead to the fallback.
        _workers = Enumerable.Range(0, _options.PoolSize).Select(_ => new ServeWorker(
            (onFailed, token) => ServeProcess.StartAsync(CliCommand.Resolve(_options), arguments, _options.WorkingDirectory, _options.StartupTimeout, onFailed, _logger, token),
            _options, _logger, OnReady, OnGaveUp) { BeforePublish = BeforePublishForTest }).ToArray();
        var starts = _workers.Select(w => w.StartAsync()).ToArray();
        try
        {
            await Task.WhenAll(starts).ConfigureAwait(false);
        }
        catch (Exception) when (starts.Any(s => s.IsCompletedSuccessfully))
        {
            // Some slots are running; the others restart in the background.
        }
        catch (Exception e) when (_options.FallbackToCli)
        {
            await SwitchToFallbackAsync(e).ConfigureAwait(false);
        }
        catch (Exception)
        {
            // Requests get the failure as MjmlTailwindUnavailableException; restarts carry on.
        }
    }

    void OnReady(ServeProcess process)
    {
        Volatile.Write(ref _version, process.Version);
        // Re-read on every start: the config file or the CLI may have changed since the last one.
        Volatile.Write(ref _fingerprint, ResultCache.Fingerprint(_options, _configPath, process.Version));
    }

    void OnGaveUp(ServeWorker worker)
    {
        if (!_options.FallbackToCli || Volatile.Read(ref _disposed) != 0) return;
        if (_workers.All(w => w.GaveUp))
            _ = SwitchToFallbackAsync(worker.LastFailure ?? new MjmlTailwindUnavailableException("mjml-tailwind serve gave up."));
    }

    async Task SwitchToFallbackAsync(Exception reason)
    {
        lock (_gate)
        {
            if (_fallback is not null || Volatile.Read(ref _disposed) != 0) return;
            _fallback = new CliFallback(_options, _configPath, _disposing.Token);
        }
        Log.FallingBack(_logger, reason);
        foreach (var worker in _workers) await worker.DisposeAsync().ConfigureAwait(false);
    }

    async ValueTask<byte[]> FingerprintAsync(CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _fingerprint) is { } fingerprint) return fingerprint;
        if (Volatile.Read(ref _fallback) is { } fallback)
        {
            var version = await fallback.VersionAsync(cancellationToken).ConfigureAwait(false);
            Volatile.Write(ref _version, version);
            fingerprint = ResultCache.Fingerprint(_options, _configPath, version);
            Volatile.Write(ref _fingerprint, fingerprint);
            return fingerprint;
        }
        // Not one process has ever been ready, and there's no fallback: there's nothing to key on.
        throw Unavailable();
    }

    /// <summary>
    /// Stops every process: closes its stdin, so it answers what it has already read and exits, and
    /// kills its process tree if it hasn't exited within <see cref="MjmlTailwindOptions.ShutdownTimeout"/>.
    /// </summary>
    public async ValueTask DisposeAsync()
    {
        Task? started;
        lock (_gate)
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            started = _started;
        }
        // Disposing the workers also cancels a start in progress, so the wait after it is short.
        await Task.WhenAll(_workers.Select(w => w.DisposeAsync())).ConfigureAwait(false);
        if (started is not null)
            await started.ContinueWith(static _ => { }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default).ConfigureAwait(false);
        // Ends one-off CLI calls in flight (they kill their process) and in-flight cache fills.
        await _disposing.CancelAsync().ConfigureAwait(false);
    }

    /// <summary>Stops every process, blocking. Prefer <see cref="DisposeAsync"/>.</summary>
    public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();
}
