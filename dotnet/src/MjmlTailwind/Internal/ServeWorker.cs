using System.Diagnostics.CodeAnalysis;
using Microsoft.Extensions.Logging;

namespace MjmlTailwind.Internal;

/// <summary>
/// One slot of the pool: keeps a <see cref="ServeProcess"/> running. After the process exits,
/// requests don't wait for its replacement (the client fails them, or sends them to another slot);
/// the restart happens in the background, after a delay that doubles with each consecutive failure,
/// until <see cref="MjmlTailwindOptions.MaxRestartAttempts"/> failures in a row.
/// </summary>
[SuppressMessage("Design", "CA1001", Justification = "The token source has no timer to free, and restarts in flight still read its token after DisposeAsync.")]
internal sealed class ServeWorker(
    Func<Action<ServeProcess, Exception>, CancellationToken, Task<ServeProcess>> start,
    MjmlTailwindOptions options,
    ILogger logger,
    Action<ServeProcess> onReady,
    Action<ServeWorker> onGaveUp)
{
    readonly object _gate = new();
    readonly CancellationTokenSource _disposed = new();
    TaskCompletionSource _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    ServeProcess? _current;
    Task? _initialStart;
    Exception? _lastFailure;
    int _failures;
    bool _gaveUp;
    bool _everReady;

    /// <summary>The running process, or null while there is none.</summary>
    public ServeProcess? Current => Volatile.Read(ref _current);
    public bool GaveUp { get { lock (_gate) return _gaveUp; } }
    public Exception? LastFailure { get { lock (_gate) return _lastFailure; } }

    /// <summary>The first start. Faults with its failure; a restart is already scheduled by then.</summary>
    public Task StartAsync()
    {
        lock (_gate) return _initialStart ??= StartProcessAsync(TimeSpan.Zero);
    }

    /// <summary>
    /// Waits until a process is running: at once if one is, through a restart in progress if one is
    /// scheduled. Throws when restarts were exhausted, or when no process has ever been ready here
    /// (the first start's failure is the answer then, rather than a wait through every retry).
    /// </summary>
    public async Task WaitReadyAsync(CancellationToken cancellationToken)
    {
        await StartAsync().ContinueWith(static _ => { }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default).ConfigureAwait(false);
        Task ready;
        lock (_gate)
        {
            if (_current is not null) return;
            if (_gaveUp || !_everReady) throw Unavailable();
            ready = _ready.Task;
        }
        await ready.WaitAsync(cancellationToken).ConfigureAwait(false);
    }

    public MjmlTailwindUnavailableException Unavailable()
    {
        lock (_gate)
        {
            var last = _lastFailure;
            var why = last is null ? "it isn't running" : last.Message;
            return _gaveUp
                ? new MjmlTailwindUnavailableException($"mjml-tailwind serve failed {_failures} times in a row and won't be restarted: {why}", last)
                : new MjmlTailwindUnavailableException($"mjml-tailwind serve isn't running ({(_everReady ? "restarting" : "starting failed")}): {why}", last);
        }
    }

    async Task StartProcessAsync(TimeSpan delay)
    {
        if (delay > TimeSpan.Zero) await Task.Delay(delay, _disposed.Token).ConfigureAwait(false);
        ServeProcess process;
        try
        {
            process = await start(OnProcessFailed, _disposed.Token).ConfigureAwait(false);
        }
        catch (Exception e) when (!_disposed.IsCancellationRequested)
        {
            Log.StartFailed(logger, e);
            Failed(null, e);
            throw;
        }

        bool disposed;
        lock (_gate)
        {
            disposed = _disposed.IsCancellationRequested;
            if (!disposed)
            {
                _current = process;
                _everReady = true;
                _ready.TrySetResult();
            }
        }
        if (disposed)
        {
            await process.StopAsync(options.ShutdownTimeout).ConfigureAwait(false);
            return;
        }
        onReady(process);
    }

    void OnProcessFailed(ServeProcess process, Exception reason) => Failed(process, reason);

    void Failed(ServeProcess? process, Exception reason)
    {
        TimeSpan delay;
        int failures;
        TaskCompletionSource ready;
        bool gaveUp;
        lock (_gate)
        {
            if (process is not null && !ReferenceEquals(_current, process)) return;
            _current = null;
            _lastFailure = reason;
            if (_disposed.IsCancellationRequested) return;
            // A process that answered something was healthy: its failure starts a new count.
            if (process is { Answered: > 0 }) _failures = 0;
            failures = ++_failures;
            if (_ready.Task.IsCompleted) _ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            ready = _ready;
            // A protocol version this package doesn't know won't change on a restart.
            var hopeless = reason is MjmlTailwindProtocolException && process is null;
            gaveUp = _gaveUp = hopeless || failures > options.MaxRestartAttempts;
            var exponent = Math.Min(failures - 1, 30);
            delay = TimeSpan.FromTicks((long)Math.Min(options.RestartDelay.Ticks * Math.Pow(2, exponent), options.MaxRestartDelay.Ticks));
        }

        if (gaveUp)
        {
            Log.GaveUp(logger, failures, reason);
            // The client hears first (it may switch to the fallback), then anyone waiting for a restart.
            onGaveUp(this);
            ready.TrySetException(Unavailable());
            _ = ready.Task.Exception;
            return;
        }
        Log.Restarting(logger, delay, failures, options.MaxRestartAttempts);
        _ = StartProcessAsync(delay).ContinueWith(
            static t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
    }

    public async Task DisposeAsync()
    {
        ServeProcess? process;
        lock (_gate)
        {
            if (_disposed.IsCancellationRequested) return;
            _disposed.Cancel();
            process = _current;
            _current = null;
            _ready.TrySetException(new ObjectDisposedException(nameof(MjmlTailwindClient)));
            _ = _ready.Task.Exception;
        }
        if (process is not null) await process.StopAsync(options.ShutdownTimeout).ConfigureAwait(false);
    }
}
