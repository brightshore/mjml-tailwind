namespace Hosts;

public static class HostFactory
{
    public const string Names = "cli | sidecar | sidecar-poolN | jering | jering-poolN | clearscript | clearscript-poolN | bun | bun-poolN | bun-native | bun-native-poolN";

    /// <summary>A host by name. `render` matters only to ClearScript, which must load mjml-browser up front.</summary>
    public static IMjmlTailwindHost Create(string name, bool render)
    {
        static int Pool(string name, string prefix) => int.Parse(name[(prefix.Length + "-pool".Length)..]);
        return name switch
        {
            "cli" => new CliHost(),
            "sidecar" => new SidecarHost(),
            _ when name.StartsWith("sidecar-pool") => new SidecarPool(Pool(name, "sidecar")),
            "bun" => Bun(),
            _ when name.StartsWith("bun-pool") => new SidecarPool(Pool(name, "bun"), Bun),
            "bun-native" => BunNative(),
            _ when name.StartsWith("bun-native-pool") => new SidecarPool(Pool(name, "bun-native"), BunNative),
            "jering" => new JeringHost(),
            _ when name.StartsWith("jering-pool") => new JeringHost(Pool(name, "jering")),
            "clearscript" => new ClearScriptHost(1, render),
            _ when name.StartsWith("clearscript-pool") => new ClearScriptHost(Pool(name, "clearscript"), render),
            _ => throw new ArgumentException($"Unknown host '{name}'. Hosts: {Names}"),
        };
    }

    /// <summary>The sidecar compiled into one self-contained binary with `bun build --compile`.</summary>
    static SidecarHost Bun() => new(Path.Combine(Paths.JsOut, "mjml-tailwind-sidecar"), "bun");

    /// <summary>The same, with lightningcss's native addon embedded instead of lightningcss-wasm.</summary>
    static SidecarHost BunNative() => new(Path.Combine(Paths.JsOut, "mjml-tailwind-sidecar-native"), "bun-native");
}
