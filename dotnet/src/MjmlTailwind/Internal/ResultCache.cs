using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace MjmlTailwind.Internal;

/// <summary>A bounded least-recently-used map from request keys to results.</summary>
internal sealed class ResultCache(int capacity)
{
    readonly Dictionary<string, LinkedListNode<(string Key, TransformResult Value)>> _map = new(StringComparer.Ordinal);
    readonly LinkedList<(string Key, TransformResult Value)> _order = new();

    public int Count
    {
        get { lock (_map) return _map.Count; }
    }

    public bool TryGet(string key, out TransformResult result)
    {
        lock (_map)
        {
            if (_map.TryGetValue(key, out var node))
            {
                _order.Remove(node);
                _order.AddFirst(node);
                result = node.Value.Value;
                return true;
            }
        }
        result = null!;
        return false;
    }

    public void Set(string key, TransformResult result)
    {
        lock (_map)
        {
            if (_map.TryGetValue(key, out var existing)) _order.Remove(existing);
            var node = _order.AddFirst((key, result));
            _map[key] = node;
            while (_map.Count > capacity)
            {
                var last = _order.Last!;
                _order.RemoveLast();
                _map.Remove(last.Value.Key);
            }
        }
    }

    /// <summary>
    /// SHA-256 of everything that decides a result's bytes: the configuration (config file bytes,
    /// flags, CLI version, <see cref="MjmlTailwindOptions.CacheVersion"/>), then the request.
    /// Files the config itself pulls in (<c>@import</c>, <c>@plugin</c>) aren't read.
    /// </summary>
    public static byte[] Fingerprint(MjmlTailwindOptions options, string? configPath, string cliVersion)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        AppendString(hash, "MjmlTailwind/1");
        AppendString(hash, cliVersion);
        AppendString(hash, options.Strict ? "strict" : "lenient");
        AppendString(hash, options.AutoDark ? "auto-dark" : "no-auto-dark");
        AppendString(hash, options.CacheVersion);
        AppendString(hash, configPath);
        if (configPath is not null)
        {
            byte[] config;
            try
            {
                config = File.ReadAllBytes(configPath);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // The process read it a moment ago; if it's gone now, key on that, not on stale bytes.
                config = Encoding.UTF8.GetBytes($"unreadable: {e.GetType().Name}");
            }
            AppendLength(hash, config.Length);
            hash.AppendData(config);
        }
        return hash.GetHashAndReset();
    }

    public static string Key(byte[] fingerprint, string source, string? filename, bool html)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(fingerprint);
        hash.AppendData([html ? (byte)1 : (byte)0]);
        AppendString(hash, filename);
        AppendString(hash, source);
        return Convert.ToHexString(hash.GetHashAndReset());
    }

    // Length-prefixed, with null distinct from "", so no two inputs run together into one key.
    // The UTF-16 code units are hashed as they are: the key never leaves this process.
    static void AppendString(IncrementalHash hash, string? value)
    {
        AppendLength(hash, value?.Length ?? -1);
        if (value is not null) hash.AppendData(MemoryMarshal.AsBytes(value.AsSpan()));
    }

    static void AppendLength(IncrementalHash hash, int length)
    {
        Span<byte> bytes = stackalloc byte[4];
        BitConverter.TryWriteBytes(bytes, length);
        hash.AppendData(bytes);
    }
}
