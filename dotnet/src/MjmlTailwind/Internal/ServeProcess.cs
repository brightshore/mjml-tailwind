using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace MjmlTailwind.Internal;

/// <summary>
/// One running <c>mjml-tailwind serve</c>. Many callers share it: their requests are written one
/// whole line at a time, and answered in the order written (README, "Ordering"), so the oldest
/// request still waiting owns the next response. Each response's id is checked against it; any
/// mismatch, unreadable line or write failure loses the pairing for good, so the process is
/// killed and everything waiting on it fails.
/// </summary>
[SuppressMessage("Design", "CA1001", Justification = "The pipes close with the Process, which StopAsync disposes; the semaphore never allocates a wait handle.")]
internal sealed class ServeProcess
{
    readonly Process _process;
    readonly Stream _stdin;
    readonly StreamReader _stdout;
    readonly ILogger _logger;
    readonly StderrTail _stderr = new();
    readonly Task _stderrPump;
    readonly SemaphoreSlim _writeLock = new(1, 1);
    readonly object _gate = new();
    // Requests accepted but not yet written, and requests written but not yet answered, in order.
    readonly HashSet<Slot> _unwritten = [];
    readonly Queue<Slot> _written = new();
    readonly TaskCompletionSource<Exception> _ended = new(TaskCreationOptions.RunContinuationsAsynchronously);
    Action<ServeProcess, Exception>? _onFailed;
    Exception? _failure;
    Task _reader = Task.CompletedTask;
    long _nextId;
    int _pending;
    long _answered;
    long _discarded;
    volatile bool _stopping;
    volatile bool _writing;

    ServeProcess(Process process, ILogger logger)
    {
        _process = process;
        _logger = logger;
        Pid = process.Id;
        _stdin = process.StandardInput.BaseStream;
        _stdout = new StreamReader(process.StandardOutput.BaseStream, ChildProcesses.Utf8, false, 1 << 16);
        _stderrPump = Task.Run(PumpStderrAsync);
    }

    public int Pid { get; }
    public string Version { get; private set; } = "";
    public long MaxRequestBytes { get; private set; } = Wire.DefaultMaxRequestBytes;
    /// <summary>Requests accepted and not yet answered or failed, cancelled ones included: they still hold their place.</summary>
    public int Pending => Volatile.Read(ref _pending);
    public long Answered => Interlocked.Read(ref _answered);
    /// <summary>Responses read for callers that had stopped waiting.</summary>
    public long Discarded => Interlocked.Read(ref _discarded);
    public bool IsAlive => Volatile.Read(ref _failure) is null;
    /// <summary>Why the process can serve nothing more, as soon as that is decided (before <see cref="Ended"/> completes); null while it is alive.</summary>
    public Exception? Failure => Volatile.Read(ref _failure);
    /// <summary>Whether a request line is being written right now. For tests.</summary>
    internal bool Writing => _writing;
    /// <summary>Completes, with the reason, once the process can serve nothing more.</summary>
    public Task<Exception> Ended => _ended.Task;

    /// <summary>Starts the process and waits for its ready line.</summary>
    public static async Task<ServeProcess> StartAsync(
        CliCommand command, IReadOnlyList<string> arguments, string? workingDirectory, TimeSpan timeout,
        Action<ServeProcess, Exception> onFailed, ILogger logger, CancellationToken cancellationToken)
    {
        var process = ChildProcesses.Start(command, ["serve", .. arguments], workingDirectory);
        var serve = new ServeProcess(process, logger);
        try
        {
            await serve.ReadReadyLineAsync(command, timeout, cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            ChildProcesses.Kill(process);
            await serve.DrainAsync().ConfigureAwait(false);
            ChildProcesses.Forget(process);
            throw;
        }
        serve._onFailed = onFailed;
        serve._reader = Task.Run(serve.ReadResponsesAsync, CancellationToken.None);
        Log.Ready(logger, serve.Version, serve.Pid, Wire.Protocol);
        return serve;
    }

    async Task ReadReadyLineAsync(CliCommand command, TimeSpan timeout, CancellationToken cancellationToken)
    {
        using var timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutSource.CancelAfter(timeout);
        string? line;
        try
        {
            line = await _stdout.ReadLineAsync(timeoutSource.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new MjmlTailwindStartException(
                $"{command} serve (pid {Pid}) didn't print its ready line within {timeout.TotalSeconds:0.###} s.", null, _stderr.ToString());
        }
        if (line is null)
        {
            await DrainAsync().ConfigureAwait(false);
            throw new MjmlTailwindStartException(
                $"{command} serve exited{DescribeExit()} before it was ready. A CLI older than `serve` exits like this: it needs mjml-tailwind 0.2.0 or later.",
                null, _stderr.ToString());
        }

        ReadyLine? ready;
        try
        {
            ready = Wire.ParseReady(line);
        }
        catch (JsonException e)
        {
            throw new MjmlTailwindStartException($"{command} serve printed something other than its ready line: {Wire.Excerpt(line)}", e, _stderr.ToString());
        }
        if (ready is not { Ready: true })
            throw new MjmlTailwindStartException($"{command} serve printed something other than its ready line: {Wire.Excerpt(line)}", null, _stderr.ToString());
        if (ready.Protocol != Wire.Protocol)
            throw new MjmlTailwindProtocolException(
                $"{command} serve (version {ready.Version ?? "unknown"}) speaks protocol {ready.Protocol?.ToString(CultureInfo.InvariantCulture) ?? "(none)"}, " +
                $"but this MjmlTailwind package only knows protocol {Wire.Protocol}. Use a version of the MjmlTailwind NuGet package that matches the mjml-tailwind npm package.");
        Version = ready.Version ?? "";
        if (ready.MaxRequestBytes is > 0) MaxRequestBytes = ready.MaxRequestBytes.Value;
    }

    /// <summary>
    /// Sends one request. Cancelling stops the caller waiting at once. A request not yet written is
    /// then never sent; one already written keeps its place in the queue, and its response is read
    /// and discarded when it comes, so the responses after it still pair up.
    /// </summary>
    public async Task<ServeResponse> SendAsync(string source, string? filename, bool html, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var id = Interlocked.Increment(ref _nextId);
        if (Wire.RequestLine(id, source, filename, html, MaxRequestBytes) is not { } line)
        {
            return new ServeResponse
            {
                Ok = false,
                Error = new ServeError
                {
                    Code = "request-too-large",
                    Message = $"the request line would be over {MaxRequestBytes} bytes, the most mjml-tailwind serve accepts; it wasn't sent",
                },
                Diagnostics = [],
            };
        }

        var slot = new Slot(id, line);
        lock (_gate)
        {
            if (_failure is { } failure) throw Unusable(failure);
            _unwritten.Add(slot);
            _pending++;
        }
        _ = WriteAsync(slot);
        if (!cancellationToken.CanBeCanceled) return await slot.Task.ConfigureAwait(false);
        using (cancellationToken.UnsafeRegister(static (state, token) => ((Slot)state!).TrySetCanceled(token), slot))
            return await slot.Task.ConfigureAwait(false);
    }

    async Task WriteAsync(Slot slot)
    {
        await _writeLock.WaitAsync().ConfigureAwait(false);
        try
        {
            lock (_gate)
            {
                // Failed while it waited, or cancelled before its write started: it never goes out.
                if (!_unwritten.Remove(slot)) return;
                if (slot.Task.IsCompleted)
                {
                    _pending--;
                    return;
                }
                _written.Enqueue(slot);
            }
            // Once a line has started, it is written whole whatever happens to its caller: a part of
            // a line left in the pipe would be glued to the next request and break the pairing.
            _writing = true;
            await _stdin.WriteAsync(slot.Line, CancellationToken.None).ConfigureAwait(false);
            await _stdin.FlushAsync(CancellationToken.None).ConfigureAwait(false);
            _writing = false;
        }
        catch (Exception e)
        {
            // Part of the line may be in the pipe: this process can't be trusted with another request.
            Fail(new MjmlTailwindProcessExitedException(
                $"Writing to mjml-tailwind serve (pid {Pid}) failed: {e.Message}", ChildProcesses.ExitCode(_process), e, _stderr.ToString()));
        }
        finally
        {
            _writeLock.Release();
        }
    }

    async Task ReadResponsesAsync()
    {
        Exception reason;
        try
        {
            while (await _stdout.ReadLineAsync().ConfigureAwait(false) is { } line)
                if (!string.IsNullOrWhiteSpace(line)) Deliver(line);
            await DrainAsync().ConfigureAwait(false);
            reason = _stopping
                ? new MjmlTailwindProcessExitedException($"mjml-tailwind serve (pid {Pid}) was stopped{DescribeExit()}.", ChildProcesses.ExitCode(_process), null, _stderr.ToString())
                : new MjmlTailwindProcessExitedException($"mjml-tailwind serve (pid {Pid}) exited{DescribeExit()}.", ChildProcesses.ExitCode(_process), null, _stderr.ToString());
        }
        catch (MjmlTailwindProtocolException e)
        {
            reason = e;
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException)
        {
            reason = new MjmlTailwindProcessExitedException(
                $"Reading from mjml-tailwind serve (pid {Pid}) failed: {e.Message}", ChildProcesses.ExitCode(_process), e, _stderr.ToString());
        }
        Fail(reason);
    }

    void Deliver(string line)
    {
        ServeResponse? response;
        try
        {
            response = Wire.ParseResponse(line);
        }
        catch (JsonException e)
        {
            throw Violation($"mjml-tailwind serve (pid {Pid}) wrote a line that isn't a response: {Wire.Excerpt(line)}", e);
        }
        if (response is null) throw Violation($"mjml-tailwind serve (pid {Pid}) wrote a line that isn't a response: {Wire.Excerpt(line)}");

        Slot? slot;
        lock (_gate)
        {
            if (!_written.TryDequeue(out slot)) throw Violation($"mjml-tailwind serve (pid {Pid}) answered a request that was never sent: {Wire.Excerpt(line)}");
            _pending--;
        }
        // A null id is an error response for a line the process couldn't read, which is the oldest
        // one waiting. Any other id must be that request's.
        if (response.Id is { } id ? id != slot.Id : response.Error is null)
        {
            var violation = Violation($"mjml-tailwind serve (pid {Pid}) answered id {response.Id?.ToString(CultureInfo.InvariantCulture) ?? "null"} when request {slot.Id} was the oldest waiting.");
            slot.TrySetException(violation);
            throw violation;
        }
        Interlocked.Increment(ref _answered);
        if (!slot.TrySetResult(response)) Interlocked.Increment(ref _discarded);
    }

    /// <summary>Marks the process dead (the first reason wins), kills it, and fails everything waiting on it, now.</summary>
    void Fail(Exception reason)
    {
        List<Slot> waiting;
        lock (_gate)
        {
            if (_failure is not null) return;
            Volatile.Write(ref _failure, reason);
            waiting = [.. _written, .. _unwritten];
            _written.Clear();
            _unwritten.Clear();
            _pending = 0;
        }
        ChildProcesses.Kill(_process);
        // The owner hears first, so a caller that retries the moment its request fails already
        // finds this process out of rotation.
        if (!_stopping)
        {
            Log.Exited(_logger, Pid, reason);
            _onFailed?.Invoke(this, reason);
        }
        foreach (var slot in waiting) slot.TrySetException(reason);
        _ended.TrySetResult(reason);
    }

    /// <summary>
    /// Stops the process: closes its stdin, so it answers what it has read and exits; kills its
    /// process tree if it hasn't exited within <paramref name="timeout"/>. Never throws.
    /// </summary>
    public async Task StopAsync(TimeSpan timeout)
    {
        _stopping = true;
        using var deadline = new CancellationTokenSource(timeout);
        try
        {
            // Take the write lock so the close never cuts a request line in half.
            if (await _writeLock.WaitAsync(timeout).ConfigureAwait(false))
            {
                try
                {
                    _stdin.Close();
                }
                finally
                {
                    _writeLock.Release();
                }
            }
            await _process.WaitForExitAsync(deadline.Token).ConfigureAwait(false);
            Log.Stopped(_logger, Pid);
        }
        catch (Exception e) when (e is OperationCanceledException or IOException or ObjectDisposedException)
        {
            if (deadline.IsCancellationRequested) Log.KilledOnStop(_logger, Pid, timeout);
        }
        ChildProcesses.Kill(_process);
        await _reader.ConfigureAwait(false);
        Fail(new ObjectDisposedException(nameof(MjmlTailwindClient), $"mjml-tailwind serve (pid {Pid}) was stopped."));
        await DrainAsync().ConfigureAwait(false);
        ChildProcesses.Forget(_process);
    }

    /// <summary>Kills the process from outside, as a crash would. For tests.</summary>
    internal void KillForTest() => ChildProcesses.Kill(_process);

    async Task PumpStderrAsync()
    {
        try
        {
            var stderr = _process.StandardError;
            while (await stderr.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                _stderr.Add(line);
                Log.Stderr(_logger, Pid, line);
            }
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException)
        {
            // The pipe broke with the process.
        }
    }

    /// <summary>Waits briefly for the process to exit and its stderr to be read to the end, so exit codes and stderr make it into errors.</summary>
    async Task DrainAsync()
    {
        try
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await _process.WaitForExitAsync(deadline.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            ChildProcesses.Kill(_process);
        }
        await Task.WhenAny(_stderrPump, Task.Delay(TimeSpan.FromSeconds(1))).ConfigureAwait(false);
    }

    string DescribeExit() => ChildProcesses.ExitCode(_process) is { } code ? $" with code {code}" : "";

    MjmlTailwindProtocolException Violation(string message, Exception? inner = null) => new(message, inner, _stderr.ToString());

    static MjmlTailwindException Unusable(Exception failure) => failure as MjmlTailwindException
        ?? new MjmlTailwindProcessExitedException(failure.Message, null, failure);

    sealed class Slot(long id, ReadOnlyMemory<byte> line) : TaskCompletionSource<ServeResponse>(TaskCreationOptions.RunContinuationsAsynchronously)
    {
        public long Id { get; } = id;
        public ReadOnlyMemory<byte> Line { get; } = line;
    }
}
