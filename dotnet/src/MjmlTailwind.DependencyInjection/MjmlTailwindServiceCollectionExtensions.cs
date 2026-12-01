using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using MjmlTailwind;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>Registers <see cref="MjmlTailwindClient"/>.</summary>
public static class MjmlTailwindServiceCollectionExtensions
{
    /// <summary>
    /// Registers one <see cref="MjmlTailwindClient"/> as a singleton, also as <see cref="IMjmlTailwindClient"/>,
    /// logging through the container's <see cref="ILogger{TCategoryName}"/>. The container disposes it,
    /// stopping its processes, when the app shuts down.
    /// </summary>
    public static IServiceCollection AddMjmlTailwind(this IServiceCollection services, Action<MjmlTailwindOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        var options = new MjmlTailwindOptions();
        configure?.Invoke(options);
        services.TryAddSingleton(provider => new MjmlTailwindClient(options, provider.GetService<ILogger<MjmlTailwindClient>>()));
        services.TryAddSingleton<IMjmlTailwindClient>(provider => provider.GetRequiredService<MjmlTailwindClient>());
        return services;
    }
}
