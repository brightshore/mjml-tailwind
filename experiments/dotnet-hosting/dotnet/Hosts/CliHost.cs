using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;

namespace Hosts;

/// <summary>Approach 1: spawn `node dist/cli.mjs` per template, stdin in, stdout out, as an app would today.</summary>
public sealed class CliHost : IMjmlTailwindHost
{
    static readonly UTF8Encoding Utf8 = new(false);
    readonly ConcurrentDictionary<int, byte> _running = new();
    string? _configPath;

    public string Name => "cli";
    public IReadOnlyCollection<int> ChildPids => _running.Keys.ToArray();

    public Task StartAsync(string? configPath, CancellationToken ct = default)
    {
        _configPath = configPath;
        return Task.CompletedTask;
    }

    public async Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default)
    {
        var psi = new ProcessStartInfo(Paths.Node)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
        };
        psi.ArgumentList.Add(Path.Combine(Paths.Repo, "dist", "cli.mjs"));
        if (_configPath != null)
        {
            psi.ArgumentList.Add("--config");
            psi.ArgumentList.Add(_configPath);
        }
        if (html) psi.ArgumentList.Add("--html");

        using var p = Process.Start(psi)!;
        _running.TryAdd(p.Id, 0);
        var finished = false;
        try
        {
            var stdout = p.StandardOutput.ReadToEndAsync(ct);
            var stderr = p.StandardError.ReadToEndAsync(ct);
            await p.StandardInput.WriteAsync(source.AsMemory(), ct);
            p.StandardInput.Close();
            await p.WaitForExitAsync(ct);
            var output = await stdout;
            var diagnostics = (await stderr).Split('\n', StringSplitOptions.RemoveEmptyEntries);
            finished = true;
            var failed = p.ExitCode != 0;
            // With --html the CLI prints only the HTML, so the MJML step is not visible here.
            return new HostResult
            {
                Mjml = html || failed ? "" : output,
                Html = html && !failed ? output : null,
                Diagnostics = diagnostics,
                Failed = failed,
            };
        }
        finally
        {
            if (!finished)
            {
                // Cancelled or failed before the CLI exited: it may still be waiting on stdin, and
                // disposing the Process object doesn't stop it.
                try { p.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }
                await p.WaitForExitAsync(CancellationToken.None);
            }
            _running.TryRemove(p.Id, out _);
        }
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
