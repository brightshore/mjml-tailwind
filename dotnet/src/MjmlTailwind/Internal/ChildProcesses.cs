using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace MjmlTailwind.Internal;

/// <summary>
/// Every process this package starts, so none outlives the app. Children also exit by themselves
/// when their stdin closes, which the OS does when this process dies however it dies; this covers
/// a normal exit (or SIGTERM) that skipped <see cref="MjmlTailwindClient.DisposeAsync"/>, and kills
/// the whole tree, which matters when the CLI runs through a shim.
/// </summary>
internal static class ChildProcesses
{
    static readonly ConcurrentDictionary<Process, byte> Live = new();
    internal static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: false);

    /// <summary>Raised for every process started. For tests.</summary>
    internal static event Action<Process>? Started;

    static ChildProcesses() => AppDomain.CurrentDomain.ProcessExit += (_, _) =>
    {
        foreach (var process in Live.Keys) Kill(process);
    };

    public static Process Start(CliCommand command, IEnumerable<string> arguments, string? workingDirectory)
    {
        var info = new ProcessStartInfo(command.FileName)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
        };
        if (workingDirectory is not null) info.WorkingDirectory = workingDirectory;
        foreach (var argument in command.Arguments.Concat(arguments)) info.ArgumentList.Add(argument);

        Process process;
        try
        {
            process = Process.Start(info) ?? throw new MjmlTailwindStartException($"Couldn't start {command}.");
        }
        catch (Exception e) when (e is Win32Exception or FileNotFoundException or InvalidOperationException)
        {
            throw new MjmlTailwindStartException($"Couldn't start {command}: {e.Message}", e);
        }
        Live.TryAdd(process, 0);
        Started?.Invoke(process);
        return process;
    }

    /// <summary>Kills the process and its children, if it is still running. Never throws.</summary>
    public static void Kill(Process process)
    {
        try
        {
            process.Kill(entireProcessTree: true);
        }
        catch (Exception e) when (e is InvalidOperationException or Win32Exception or NotSupportedException or AggregateException)
        {
            // Already gone, or never started.
        }
    }

    public static void Forget(Process process)
    {
        Live.TryRemove(process, out _);
        process.Dispose();
    }

    public static int? ExitCode(Process process)
    {
        try
        {
            return process.HasExited ? process.ExitCode : null;
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }
}

/// <summary>The last lines a process wrote to stderr, for exception messages.</summary>
internal sealed class StderrTail
{
    const int MaxLines = 30;
    const int MaxLineLength = 2000;
    readonly Queue<string> _lines = new();

    public void Add(string line)
    {
        if (line.Length > MaxLineLength) line = string.Concat(line.AsSpan(0, MaxLineLength), "…");
        lock (_lines)
        {
            _lines.Enqueue(line);
            if (_lines.Count > MaxLines) _lines.Dequeue();
        }
    }

    public override string ToString()
    {
        lock (_lines) return string.Join(Environment.NewLine, _lines);
    }
}
