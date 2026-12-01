namespace MjmlTailwind;

/// <summary>
/// How <see cref="MjmlTailwindClient"/> finds, starts and supervises <c>mjml-tailwind serve</c>, and
/// how it caches results. The client copies these values when it is constructed: changing the
/// object afterwards has no effect on it.
/// </summary>
public sealed class MjmlTailwindOptions
{
    /// <summary>
    /// The mjml-tailwind CLI. A JavaScript file (<c>.js</c>, <c>.mjs</c> or <c>.cjs</c>, such as
    /// <c>node_modules/mjml-tailwind/dist/cli.mjs</c>) is run with <see cref="NodePath"/>; anything
    /// else is run directly as an executable (a Bun-compiled binary, say). Relative paths resolve
    /// against <see cref="WorkingDirectory"/>, or the current directory. When <c>null</c>, the client
    /// looks for <c>node_modules/.bin/mjml-tailwind</c> under <see cref="WorkingDirectory"/>, the
    /// app's base directory and the current directory, in that order, then for
    /// <c>mjml-tailwind</c> on <c>PATH</c>.
    /// </summary>
    public string? CliPath { get; set; }

    /// <summary>The Node.js executable that runs a JavaScript <see cref="CliPath"/>. Defaults to <c>node</c>, found on <c>PATH</c>.</summary>
    public string NodePath { get; set; } = "node";

    /// <summary>The CLI's <c>--config</c> file (<c>.json</c>, <c>.js</c> or <c>.mjs</c>). Relative paths resolve against <see cref="WorkingDirectory"/>, or the current directory.</summary>
    public string? ConfigPath { get; set; }

    /// <summary>The CLI's <c>--strict</c>: warnings make <see cref="TransformResult.Ok"/> false.</summary>
    public bool Strict { get; set; }

    /// <summary>When <c>false</c>, passes <c>--no-auto-dark</c>: theme colors don't get their dark twin automatically.</summary>
    public bool AutoDark { get; set; } = true;

    /// <summary>The working directory of the processes the client starts. Defaults to the current directory.</summary>
    public string? WorkingDirectory { get; set; }

    /// <summary>How many <c>serve</c> processes to run. Each uses one core; requests go to the least busy. Defaults to 1.</summary>
    public int PoolSize { get; set; } = 1;

    /// <summary>How long a process may take to print its ready line. Defaults to 30 seconds.</summary>
    public TimeSpan StartupTimeout { get; set; } = TimeSpan.FromSeconds(30);

    /// <summary>On dispose, how long a process gets to answer what it has read and exit after its stdin closes, before its process tree is killed. Defaults to 2 seconds.</summary>
    public TimeSpan ShutdownTimeout { get; set; } = TimeSpan.FromSeconds(2);

    /// <summary>The delay before the first restart after a process exits. Each consecutive failure doubles it, up to <see cref="MaxRestartDelay"/>. Defaults to 100 ms.</summary>
    public TimeSpan RestartDelay { get; set; } = TimeSpan.FromMilliseconds(100);

    /// <summary>The longest delay between restarts. Defaults to 30 seconds.</summary>
    public TimeSpan MaxRestartDelay { get; set; } = TimeSpan.FromSeconds(30);

    /// <summary>
    /// How many consecutive failures (exits, or starts that never got ready) a process slot
    /// survives before the client stops restarting it. A process that answered at least one
    /// request resets the count. Defaults to 10.
    /// </summary>
    public int MaxRestartAttempts { get; set; } = 10;

    /// <summary>Whether to cache results. Defaults to <c>true</c>.</summary>
    public bool CacheEnabled { get; set; } = true;

    /// <summary>How many results the cache holds before it drops the least recently used. Defaults to 1000.</summary>
    public int CacheCapacity { get; set; } = 1000;

    /// <summary>
    /// Any string, mixed into the cache key. Change it to invalidate cached results when something
    /// the key can't see has changed, such as a file the config pulls in with <c>@import</c> or <c>@plugin</c>.
    /// </summary>
    public string? CacheVersion { get; set; }

    /// <summary>
    /// When <c>serve</c> can't start (a CLI older than <c>serve</c>, or a failed start) or has
    /// exhausted its restarts, run the one-off CLI once per request instead, and log a warning
    /// once. Off by default: see the README for why.
    /// </summary>
    public bool FallbackToCli { get; set; }

    internal MjmlTailwindOptions Validated()
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(PoolSize, 1, nameof(PoolSize));
        ArgumentOutOfRangeException.ThrowIfLessThan(CacheCapacity, 1, nameof(CacheCapacity));
        ArgumentOutOfRangeException.ThrowIfNegative(MaxRestartAttempts, nameof(MaxRestartAttempts));
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(StartupTimeout, TimeSpan.Zero, nameof(StartupTimeout));
        ArgumentOutOfRangeException.ThrowIfLessThan(ShutdownTimeout, TimeSpan.Zero, nameof(ShutdownTimeout));
        ArgumentOutOfRangeException.ThrowIfLessThan(RestartDelay, TimeSpan.Zero, nameof(RestartDelay));
        ArgumentOutOfRangeException.ThrowIfLessThan(MaxRestartDelay, RestartDelay, nameof(MaxRestartDelay));
        ArgumentException.ThrowIfNullOrEmpty(NodePath, nameof(NodePath));
        return (MjmlTailwindOptions)MemberwiseClone();
    }
}

/// <summary>Per-call options for <see cref="MjmlTailwindClient.TransformAsync"/>.</summary>
public sealed class TransformOptions
{
    /// <summary>Goes on each diagnostic's <see cref="Diagnostic.Filename"/>, and is the path <c>mj-include</c> resolves from when rendering.</summary>
    public string? Filename { get; init; }

    /// <summary>Render the result to HTML with <c>mjml</c> 6 in the Node process, as the CLI's <c>--html</c> does.</summary>
    public bool Html { get; init; }
}
