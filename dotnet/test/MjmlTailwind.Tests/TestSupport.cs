using System.Collections.Concurrent;
using System.Diagnostics;
using Microsoft.Extensions.Logging;

namespace MjmlTailwind.Tests;

/// <summary>The repository these tests run against: its built CLI (`npm run build`) and examples.</summary>
internal static class Repo
{
    public static string Root { get; } = Find();
    public static string Cli { get; } = RequireCli();
    public static string Config => Path.Combine(Root, "examples", "mjml-tailwind.config.json");

    public static MjmlTailwindOptions Options(Action<MjmlTailwindOptions>? configure = null)
    {
        var options = new MjmlTailwindOptions { CliPath = Cli, WorkingDirectory = Root };
        configure?.Invoke(options);
        return options;
    }

    /// <summary>Runs the one-off CLI from the repo root, as a person would.</summary>
    public static (int Code, string Stdout, string Stderr) RunCli(IEnumerable<string> arguments, string? stdin = null)
    {
        var info = new ProcessStartInfo("node")
        {
            WorkingDirectory = Root,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.ArgumentList.Add(Cli);
        foreach (var argument in arguments) info.ArgumentList.Add(argument);
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        if (stdin is not null) process.StandardInput.Write(stdin);
        process.StandardInput.Close();
        process.WaitForExit();
        return (process.ExitCode, stdout.Result, stderr.Result);
    }

    public static string Section(string classes, string text = "x") =>
        $"<mjml><mj-body><mj-section class=\"{classes}\"><mj-column><mj-text>{text}</mj-text></mj-column></mj-section></mj-body></mjml>";

    static string Find()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "package.json")) && Directory.Exists(Path.Combine(dir.FullName, "dotnet")))
                return dir.FullName;
        throw new InvalidOperationException("Can't find the mjml-tailwind repository above " + AppContext.BaseDirectory);
    }

    static string RequireCli()
    {
        var cli = Path.Combine(Root, "dist", "cli.mjs");
        return File.Exists(cli) ? cli : throw new InvalidOperationException($"{cli} is missing: run `npm run build` in {Root} first.");
    }
}

/// <summary>Stand-in CLIs, written as small Node scripts, for behaviour the real one never shows.</summary>
internal static class Fakes
{
    static readonly string Dir = Directory.CreateTempSubdirectory("mjml-tailwind-dotnet-tests-").FullName;

    public static string Script(string name, string body)
    {
        var path = Path.Combine(Dir, name + ".mjs");
        File.WriteAllText(path, body);
        return path;
    }

    /// <summary>Puts a working CLI (one that runs the real one) at a path, in one rename, so no start sees half a file.</summary>
    public static void InstallCliAt(string path)
    {
        var staged = path + ".staged";
        File.WriteAllText(staged, $"await import({System.Text.Json.JsonSerializer.Serialize(new Uri(Repo.Cli).AbsoluteUri)});\n");
        File.Move(staged, path);
    }

    /// <summary>A CLI from before `serve`: the one-off commands work; `serve` exits 1 as it would.</summary>
    public static string OldCli { get; } = Script("old-cli", $$"""
        if (process.argv[2] === 'serve') {
          process.stderr.write('ENOENT: no such file or directory, open \'serve\'\n');
          process.exit(1);
        }
        await import({{System.Text.Json.JsonSerializer.Serialize(new Uri(Repo.Cli).AbsoluteUri)}});
        """);
}

internal sealed class TestLogger<T> : ILogger<T>
{
    public ConcurrentQueue<(LogLevel Level, EventId Id, string Message, Exception? Exception)> Entries { get; } = new();

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
    public bool IsEnabled(LogLevel logLevel) => true;

    readonly ConcurrentDictionary<string, TaskCompletionSource> _seen = new();

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        Entries.Enqueue((logLevel, eventId, formatter(state, exception), exception));
        if (eventId.Name is { } name) Seen(name).TrySetResult();
    }

    public int Count(string eventName) => Entries.Count(e => e.Id.Name == eventName);

    /// <summary>Completes when an event with this name (the LoggerMessage method's name) has been logged.</summary>
    public Task WaitForAsync(string eventName) => Seen(eventName).Task.WaitAsync(TimeSpan.FromSeconds(10));

    TaskCompletionSource Seen(string name) => _seen.GetOrAdd(name, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
}

internal static class ProcessCheck
{
    /// <summary>Waits for a process that may not be ours to be gone. True if it is.</summary>
    public static async Task<bool> GoneAsync(int pid, TimeSpan timeout)
    {
        Process process;
        try
        {
            process = Process.GetProcessById(pid);
        }
        catch (ArgumentException)
        {
            return true;
        }
        using (process)
        {
            try
            {
                await process.WaitForExitAsync().WaitAsync(timeout);
                return true;
            }
            catch (TimeoutException)
            {
                return false;
            }
        }
    }
}
