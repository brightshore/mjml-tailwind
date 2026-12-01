using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;

namespace MjmlTailwind.Internal;

/// <summary>
/// Runs the one-off CLI once per request, for when <c>serve</c> isn't available. About 55 ms per
/// template (200 ms with HTML) instead of about 1 ms, and its results are coarser: a failed template
/// returns no MJML, and diagnostics are parsed from the lines the CLI prints, so they carry no
/// <see cref="Diagnostic.Tag"/> or <see cref="Diagnostic.ClassName"/>.
/// </summary>
internal sealed partial class CliFallback(MjmlTailwindOptions options, string? configPath, CancellationToken disposing)
{
    Task<string>? _version;

    /// <summary>The CLI's version, looked up once and shared: each caller stops waiting on its own token.</summary>
    public Task<string> VersionAsync(CancellationToken cancellationToken)
    {
        var version = LazyInitializer.EnsureInitialized(ref _version, () => ReadVersionAsync(disposing));
        // A failed lookup isn't kept: the next caller tries again.
        if (version.IsFaulted || version.IsCanceled) Interlocked.CompareExchange(ref _version, null, version);
        return version.WaitAsync(cancellationToken);
    }

    async Task<string> ReadVersionAsync(CancellationToken cancellationToken)
    {
        var (command, code, stdout, stderr) = await RunAsync(["--version"], null, cancellationToken).ConfigureAwait(false);
        if (code != 0) throw new MjmlTailwindUnavailableException($"{command} --version exited with code {code}.", new MjmlTailwindStartException($"{command} --version exited with code {code}.", null, stderr));
        return stdout.Trim();
    }

    public async Task<TransformResult> TransformAsync(string source, string? filename, bool html, CancellationToken cancellationToken)
    {
        var arguments = new List<string>();
        if (configPath is not null) arguments.AddRange(["--config", configPath]);
        if (options.Strict) arguments.Add("--strict");
        if (!options.AutoDark) arguments.Add("--no-auto-dark");
        if (html) arguments.Add("--html");

        var (command, code, stdout, stderr) = await RunAsync(arguments, source, cancellationToken).ConfigureAwait(false);
        var diagnostics = ParseDiagnostics(stderr, filename);
        if (code == 0)
            return new TransformResult { Ok = true, Mjml = html ? null : stdout, Html = html ? stdout : null, Diagnostics = diagnostics };
        if (code == 1)
        {
            if (diagnostics.Any(d => d.Severity == DiagnosticSeverity.Error || (options.Strict && d.Severity == DiagnosticSeverity.Warning)))
                return new TransformResult { Ok = false, Diagnostics = diagnostics };
            if (html && stderr.Contains("--html needs the mjml package", StringComparison.Ordinal))
                return new TransformResult { Ok = false, Diagnostics = diagnostics, Error = TransformError.From("mjml-missing", stderr.Trim()) };
        }
        throw new MjmlTailwindException($"{command} exited with code {code}.", null, stderr);
    }

    async Task<(CliCommand Command, int Code, string Stdout, string Stderr)> RunAsync(IEnumerable<string> arguments, string? stdin, CancellationToken cancellationToken)
    {
        // Resolved per call, like each serve start: installing the CLI later is enough.
        CliCommand command;
        Process process;
        try
        {
            command = CliCommand.Resolve(options);
            process = ChildProcesses.Start(command, arguments, options.WorkingDirectory);
        }
        catch (MjmlTailwindStartException e)
        {
            throw new MjmlTailwindUnavailableException($"The mjml-tailwind CLI isn't available: {e.Message}", e);
        }
        try
        {
            var stdout = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
            var stderr = process.StandardError.ReadToEndAsync(CancellationToken.None);
            try
            {
                if (stdin is not null) await process.StandardInput.WriteAsync(stdin.AsMemory(), cancellationToken).ConfigureAwait(false);
                process.StandardInput.Close();
            }
            catch (IOException)
            {
                // It exited without reading everything (a bad config, say): its exit code and stderr say why.
            }
            await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            return (command, process.ExitCode, await stdout.ConfigureAwait(false), await stderr.ConfigureAwait(false));
        }
        catch (OperationCanceledException)
        {
            // Disposing a Process doesn't end it: kill the tree, and wait for it to be gone.
            ChildProcesses.Kill(process);
            await process.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
        finally
        {
            ChildProcesses.Forget(process);
        }
    }

    static List<Diagnostic> ParseDiagnostics(string stderr, string? filename)
    {
        var diagnostics = new List<Diagnostic>();
        foreach (var line in stderr.Split('\n'))
        {
            var match = DiagnosticLine().Match(line.TrimEnd('\r'));
            if (!match.Success) continue;
            diagnostics.Add(new Diagnostic
            {
                Filename = filename,
                Line = int.Parse(match.Groups["line"].ValueSpan, CultureInfo.InvariantCulture),
                Column = int.Parse(match.Groups["column"].ValueSpan, CultureInfo.InvariantCulture),
                Severity = Enum.Parse<DiagnosticSeverity>(match.Groups["severity"].ValueSpan, ignoreCase: true),
                Code = match.Groups["code"].Value,
                Message = match.Groups["message"].Value,
            });
        }
        return diagnostics;
    }

    // formatDiagnostic: `file:line:col severity code message`. The CLI reads stdin as `<stdin>`.
    [GeneratedRegex(@"^(?<file>.*):(?<line>\d+):(?<column>\d+) (?<severity>error|warning|info) (?<code>\S+) (?<message>.*)$")]
    private static partial Regex DiagnosticLine();
}
