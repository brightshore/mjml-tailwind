using System.Buffers;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MjmlTailwind.Internal;

// The protocol 1 messages (README.md, "Protocol 1"). Unknown fields are ignored, as the contract asks.

internal sealed class ReadyLine
{
    public bool Ready { get; set; }
    public string? Version { get; set; }
    public int? Protocol { get; set; }
    public long? MaxRequestBytes { get; set; }
}

internal sealed class ServeRequest
{
    public long Id { get; set; }
    public string Source { get; set; } = "";
    public string? Filename { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool Html { get; set; }
}

internal sealed class ServeResponse
{
    public long? Id { get; set; }
    public bool Ok { get; set; }
    public string? Mjml { get; set; }
    public string? Html { get; set; }
    public ServeError? Error { get; set; }
    public List<Diagnostic>? Diagnostics { get; set; }
}

internal sealed class ServeError
{
    public string? Code { get; set; }
    public string? Message { get; set; }
}

// Source-generated, so nothing here needs reflection and the package works under Native AOT.
[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ReadyLine))]
[JsonSerializable(typeof(ServeRequest))]
[JsonSerializable(typeof(ServeResponse))]
internal sealed partial class WireJson : JsonSerializerContext;

internal static class Wire
{
    public const int Protocol = 1;
    public const long DefaultMaxRequestBytes = 8 * 1024 * 1024;

    // The default encoder escapes <, >, & and ' as <..., six bytes each: an MJML template
    // would grow several-fold on the wire and hit the 8 MiB limit far sooner. Nothing here is
    // embedded in HTML, so the relaxed encoder is safe; it still escapes quotes, backslashes and
    // control characters, so a line never contains a raw newline.
    static readonly WireJson Context = new(new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    });

    /// <summary>The request as one line, newline included, or null when it is over <paramref name="maxBytes"/> (newline excluded).</summary>
    public static ReadOnlyMemory<byte>? RequestLine(long id, string source, string? filename, bool html, long maxBytes)
    {
        // Every UTF-16 code unit becomes at least one byte, so this needs no encoding to rule out.
        if (source.Length > maxBytes) return null;
        var buffer = new ArrayBufferWriter<byte>(source.Length + 64);
        using (var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = Context.Options.Encoder, SkipValidation = true }))
            JsonSerializer.Serialize(writer, new ServeRequest { Id = id, Source = source, Filename = filename, Html = html }, Context.ServeRequest);
        if (buffer.WrittenCount > maxBytes) return null;
        buffer.Write("\n"u8);
        return buffer.WrittenMemory;
    }

    public static ReadyLine? ParseReady(string line) => JsonSerializer.Deserialize(line, Context.ReadyLine);

    public static ServeResponse? ParseResponse(string line) => JsonSerializer.Deserialize(line, Context.ServeResponse);

    public static string Excerpt(string line) => line.Length <= 200 ? line : string.Concat(line.AsSpan(0, 200), "…");
}
