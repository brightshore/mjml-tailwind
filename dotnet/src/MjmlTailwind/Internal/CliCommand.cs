namespace MjmlTailwind.Internal;

/// <summary>How to run the mjml-tailwind CLI: an executable, and the arguments that come before the CLI's own.</summary>
internal sealed record CliCommand(string FileName, IReadOnlyList<string> Arguments)
{
    const string Name = "mjml-tailwind";

    public override string ToString() => string.Join(' ', Arguments.Prepend(FileName).Select(a => a.Contains(' ') ? $"\"{a}\"" : a));

    /// <summary>Resolves the command, as <see cref="MjmlTailwindOptions.CliPath"/> documents.</summary>
    public static CliCommand Resolve(MjmlTailwindOptions options)
    {
        var baseDir = options.WorkingDirectory is null ? Environment.CurrentDirectory : Path.GetFullPath(options.WorkingDirectory);
        if (options.CliPath is not null)
        {
            var cli = Path.GetFullPath(options.CliPath, baseDir);
            if (!File.Exists(cli))
                throw new MjmlTailwindStartException($"{nameof(MjmlTailwindOptions)}.{nameof(MjmlTailwindOptions.CliPath)} is {cli}, which doesn't exist.");
            return FromPath(cli, options.NodePath);
        }

        var searched = new List<string>();
        foreach (var dir in new[] { options.WorkingDirectory is null ? null : baseDir, AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            if (dir is null || searched.Contains(Path.GetFullPath(dir))) continue;
            searched.Add(Path.GetFullPath(dir));
            var bin = Path.Combine(dir, "node_modules", ".bin", Name);
            if (!File.Exists(bin) && !File.Exists(bin + ".cmd")) continue;
            // Run the package's script with node rather than the .bin shim: on Windows the shim is a
            // .cmd file, and with pnpm a shell script, and NodePath wouldn't apply through either.
            var script = Path.Combine(dir, "node_modules", Name, "dist", "cli.mjs");
            return File.Exists(script) ? new CliCommand(options.NodePath, [script]) : FromPath(File.Exists(bin) ? bin : bin + ".cmd", options.NodePath);
        }

        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        string[] names = OperatingSystem.IsWindows() ? [Name + ".cmd", Name + ".exe", Name] : [Name];
        foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            foreach (var name in names)
            {
                var candidate = Path.Combine(dir, name);
                if (!File.Exists(candidate)) continue;
                // A global npm install on Windows puts the package beside its .cmd shim.
                var script = Path.Combine(dir, "node_modules", Name, "dist", "cli.mjs");
                return OperatingSystem.IsWindows() && File.Exists(script) ? new CliCommand(options.NodePath, [script]) : FromPath(candidate, options.NodePath);
            }
        }

        throw new MjmlTailwindStartException(
            $"Couldn't find the mjml-tailwind CLI: no node_modules/.bin/{Name} under {string.Join(", ", searched)}, and no {Name} on PATH. " +
            $"Install it with `npm install mjml-tailwind tailwindcss`, or set {nameof(MjmlTailwindOptions)}.{nameof(MjmlTailwindOptions.CliPath)}.");
    }

    static CliCommand FromPath(string path, string nodePath)
    {
        // npm's .bin entries are symlinks to the script on macOS and Linux: follow them, so the
        // script runs with NodePath instead of whatever `node` its shebang finds.
        var target = path;
        try
        {
            if (File.ResolveLinkTarget(path, returnFinalTarget: true) is { } link) target = link.FullName;
        }
        catch (IOException)
        {
            // Not a link we can follow: run the path as given.
        }
        return IsScript(target) ? new CliCommand(nodePath, [target]) : new CliCommand(path, []);
    }

    static bool IsScript(string path) =>
        Path.GetExtension(path).ToLowerInvariant() is ".js" or ".mjs" or ".cjs";
}
