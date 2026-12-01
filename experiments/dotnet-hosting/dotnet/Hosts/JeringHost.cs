using System.Diagnostics;
using Jering.Javascript.NodeJS;
using Microsoft.Extensions.DependencyInjection;

namespace Hosts;

/// <summary>
/// Approach 2b: the same sidecar idea, ready-made by Jering.Javascript.NodeJS. It runs Node as an
/// HTTP server and invokes js/jering-module.cjs, which Node keeps cached between calls.
/// </summary>
public sealed class JeringHost(int processes = 1) : IMjmlTailwindHost
{
    ServiceProvider? _services;
    INodeJSService? _node;
    string? _configPath;
    int[] _children = [];
    readonly string _module = Path.Combine(Paths.Js, "jering-module.cjs");

    public string Name => processes == 1 ? "jering" : $"jering-pool{processes}";
    // Jering starts its Node processes lazily (in MultiProcess mode, as calls arrive), so look for
    // them again now and then rather than once.
    public IReadOnlyCollection<int> ChildPids
    {
        get
        {
            if (Environment.TickCount64 - _childrenAt > 2000) RefreshChildren();
            return _children;
        }
    }

    long _childrenAt;

    void RefreshChildren()
    {
        _childrenAt = Environment.TickCount64;
        _children = ProcessMemory.Children(Environment.ProcessId)
            .Where(pid => { try { using var p = Process.GetProcessById(pid); return p.ProcessName.Contains("node"); } catch { return false; } })
            .ToArray();
    }

    public async Task StartAsync(string? configPath, CancellationToken ct = default)
    {
        _configPath = configPath;
        var services = new ServiceCollection();
        services.AddNodeJS();
        services.Configure<NodeJSProcessOptions>(o => o.ProjectPath = Paths.Js);
        services.Configure<OutOfProcessNodeJSServiceOptions>(o =>
        {
            if (processes > 1)
            {
                o.Concurrency = Concurrency.MultiProcess;
                o.ConcurrencyDegree = processes;
            }
        });
        _services = services.BuildServiceProvider();
        _node = _services.GetRequiredService<INodeJSService>();
        // Jering starts Node on the first call; a warm-up transform makes start include the Tailwind compile.
        await TransformAsync("<mjml><mj-body></mj-body></mjml>", false, ct);
        RefreshChildren();
    }

    public async Task<HostResult> TransformAsync(string source, bool html, CancellationToken ct = default) =>
        (await _node!.InvokeFromFileAsync<HostResult>(_module, "transform", [source, _configPath, html], ct))!;

    public ValueTask DisposeAsync()
    {
        _services?.Dispose();
        return ValueTask.CompletedTask;
    }
}
