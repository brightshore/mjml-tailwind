using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Hosts;

/// <summary>One mjml-tailwind transform, optionally rendered to HTML by MJML 6 in the same host.</summary>
public sealed class HostResult
{
    public string Mjml { get; set; } = "";
    public string[] Diagnostics { get; set; } = [];
    public bool Failed { get; set; }
    public string? Html { get; set; }
    /// <summary>Set when the host itself failed (crash, protocol error), not the template.</summary>
    public string? Error { get; set; }
}

/// <summary>
/// A way of running mjml-tailwind from .NET. <see cref="StartAsync"/> does whatever happens once
/// (start a process, create engines, compile the Tailwind design); <see cref="TransformAsync"/> is
/// what an app calls per template. All hosts are safe to call from several threads at once.
/// </summary>
public interface IMjmlTailwindHost : IAsyncDisposable
{
    string Name { get; }
    Task StartAsync(string? configPath, CancellationToken ct = default);
    Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default);
    /// <summary>Child processes alive now, for memory accounting.</summary>
    IReadOnlyCollection<int> ChildPids { get; }
}

public static class Paths
{
    /// <summary>experiments/dotnet-hosting, found by walking up from the binary (or MTW_EXPERIMENT).</summary>
    public static string Experiment { get; } = Find();
    public static string Repo => Path.GetFullPath(Path.Combine(Experiment, "../.."));
    public static string Js => Path.Combine(Experiment, "js");
    public static string JsOut => Path.Combine(Js, "out");
    public static string Results => Path.Combine(Experiment, "results");
    public static string Node { get; } = Environment.GetEnvironmentVariable("MTW_NODE") ?? "node";

    public static string Resolve(string relativeToExperiment) => Path.GetFullPath(Path.Combine(Experiment, relativeToExperiment));

    static string Find()
    {
        var env = Environment.GetEnvironmentVariable("MTW_EXPERIMENT");
        if (!string.IsNullOrEmpty(env)) return Path.GetFullPath(env);
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "js", "build.mjs")) && Directory.Exists(Path.Combine(dir.FullName, "corpus")))
                return dir.FullName;
        }
        throw new InvalidOperationException("Can't find experiments/dotnet-hosting: set MTW_EXPERIMENT.");
    }
}

public sealed class Case
{
    public string Name { get; set; } = "";
    public string Config { get; set; } = "";
    public string Input { get; set; } = "";
    public string? ConfigPath { get; set; }
    public int Exit { get; set; }
    public Dictionary<string, string> Expected { get; set; } = [];

    [JsonIgnore] public string Source => File.ReadAllText(Paths.Resolve(Input));
    [JsonIgnore] public string? FullConfigPath => ConfigPath is null ? null : Paths.Resolve(ConfigPath);
    public string ExpectedText(string kind) => File.ReadAllText(Paths.Resolve(Expected[kind]));

    public static List<Case> Load()
    {
        var path = Path.Combine(Paths.JsOut, "cases.json");
        if (!File.Exists(path)) throw new InvalidOperationException($"{path} is missing: run `node js/build.mjs` first.");
        return JsonSerializer.Deserialize(File.ReadAllText(path), HostsJson.Default.ListCase)!;
    }
}

// Source-generated JSON, so the hosts work in a Native AOT build.
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(List<Case>))]
[JsonSerializable(typeof(HostResult))]
[JsonSerializable(typeof(SidecarRequest))]
[JsonSerializable(typeof(SidecarResponse))]
public partial class HostsJson : JsonSerializerContext;

public sealed class SidecarRequest
{
    public long Id { get; set; }
    public string Source { get; set; } = "";
    public bool Html { get; set; }
}

public sealed class SidecarResponse
{
    public long Id { get; set; }
    public bool? Ready { get; set; }
    public int? Pid { get; set; }
    public string? Mjml { get; set; }
    public string[]? Diagnostics { get; set; }
    public bool Failed { get; set; }
    public string? Html { get; set; }
    public string? Error { get; set; }
}

public static class ProcessMemory
{
    /// <summary>Resident memory of a process in bytes, or 0 when it has gone.</summary>
    public static long WorkingSet(int pid)
    {
        try
        {
            using var p = Process.GetProcessById(pid);
            return p.WorkingSet64;
        }
        catch (ArgumentException) { return 0; }
        catch (InvalidOperationException) { return 0; }
    }

    /// <summary>Direct children of a process, via pgrep (macOS/Linux).</summary>
    public static int[] Children(int pid)
    {
        try
        {
            var psi = new ProcessStartInfo("pgrep", $"-P {pid}") { RedirectStandardOutput = true, UseShellExecute = false };
            using var p = Process.Start(psi)!;
            var text = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            return text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToArray();
        }
        catch (Exception) { return []; }
    }
}
