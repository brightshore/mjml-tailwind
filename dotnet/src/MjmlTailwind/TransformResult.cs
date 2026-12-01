using System.Text.Json.Serialization;

namespace MjmlTailwind;

/// <summary>The outcome of one transform: the MJML (or HTML), the template's diagnostics, or a request error.</summary>
public sealed class TransformResult
{
    /// <summary>
    /// <c>true</c> when there is no error diagnostic (and, with <see cref="MjmlTailwindOptions.Strict"/>,
    /// no warning either): the rule the CLI's exit code follows. Always <c>false</c> when <see cref="Error"/> is set.
    /// </summary>
    public bool Ok { get; init; }

    /// <summary>
    /// The rewritten MJML. Set unless <see cref="Html"/> is, or <see cref="Error"/> is. A result that
    /// isn't <see cref="Ok"/> still carries its MJML from <c>serve</c>, but not from the one-off CLI fallback.
    /// </summary>
    public string? Mjml { get; init; }

    /// <summary>The rendered HTML, when HTML was asked for and the result is <see cref="Ok"/>.</summary>
    public string? Html { get; init; }

    /// <summary>The template's diagnostics, possibly empty.</summary>
    public IReadOnlyList<Diagnostic> Diagnostics { get; init; } = [];

    /// <summary>Set when the request itself failed (see <see cref="TransformErrorCode"/>), rather than the template.</summary>
    public TransformError? Error { get; init; }

    /// <summary>Returns this result when it is <see cref="Ok"/>, and throws <see cref="MjmlTailwindTransformException"/> listing what went wrong otherwise.</summary>
    public TransformResult EnsureOk() => Ok ? this : throw new MjmlTailwindTransformException(this);
}

/// <summary>A diagnostic from mjml-tailwind, as its JavaScript API returns it.</summary>
public sealed class Diagnostic
{
    /// <summary>How bad it is.</summary>
    public DiagnosticSeverity Severity { get; init; }

    /// <summary>A stable code, such as <c>unknown-class</c> or <c>head-style-fallback</c>.</summary>
    public string Code { get; init; } = "";

    /// <summary>A message for people. It may change between versions.</summary>
    public string Message { get; init; } = "";

    /// <summary>The tag the class sits on, such as <c>mj-button</c>. Empty from the one-off CLI fallback, which doesn't print it.</summary>
    public string Tag { get; init; } = "";

    /// <summary>The 1-based line.</summary>
    public int Line { get; init; }

    /// <summary>The 1-based column.</summary>
    public int Column { get; init; }

    /// <summary>The class the diagnostic is about, where it applies. Not set by the one-off CLI fallback.</summary>
    public string? ClassName { get; init; }

    /// <summary>The <see cref="TransformOptions.Filename"/> the request named, if any.</summary>
    public string? Filename { get; init; }

    /// <summary><c>file:line:col severity code message</c>, as the CLI prints it.</summary>
    public override string ToString() =>
        $"{Filename ?? "<input>"}:{Line}:{Column} {Severity.ToString().ToLowerInvariant()} {Code} {Message}";
}

/// <summary>A diagnostic's severity.</summary>
[JsonConverter(typeof(JsonStringEnumConverter<DiagnosticSeverity>))]
public enum DiagnosticSeverity
{
    /// <summary>Informational, such as a style that went into a head rule.</summary>
    Info,
    /// <summary>A warning; with <see cref="MjmlTailwindOptions.Strict"/> it makes the result fail.</summary>
    Warning,
    /// <summary>An error: the result isn't <see cref="TransformResult.Ok"/>.</summary>
    Error,
}

/// <summary>Why a request failed, rather than its template.</summary>
public sealed class TransformError
{
    /// <summary>The error code, when this package knows it; <see cref="TransformErrorCode.Unknown"/> otherwise, with the raw code in <see cref="CodeName"/>.</summary>
    public TransformErrorCode Code { get; init; }

    /// <summary>The protocol's code as sent, such as <c>render-failed</c>.</summary>
    public string CodeName { get; init; } = "";

    /// <summary>A message for people.</summary>
    public string Message { get; init; } = "";

    /// <inheritdoc />
    public override string ToString() => $"{CodeName}: {Message}";

    internal static TransformError From(string? codeName, string? message)
    {
        var code = codeName switch
        {
            "invalid-json" => TransformErrorCode.InvalidJson,
            "invalid-request" => TransformErrorCode.InvalidRequest,
            "request-too-large" => TransformErrorCode.RequestTooLarge,
            "transform-failed" => TransformErrorCode.TransformFailed,
            "mjml-missing" => TransformErrorCode.MjmlMissing,
            "render-failed" => TransformErrorCode.RenderFailed,
            _ => TransformErrorCode.Unknown,
        };
        return new TransformError { Code = code, CodeName = codeName ?? "", Message = message ?? "" };
    }
}

/// <summary>The error codes of protocol 1.</summary>
public enum TransformErrorCode
{
    /// <summary>A code this package doesn't know.</summary>
    Unknown,
    /// <summary><c>invalid-json</c>: the request line wasn't valid JSON. A bug in this package if it ever happens.</summary>
    InvalidJson,
    /// <summary><c>invalid-request</c>: a field was missing or of the wrong type. A bug in this package if it ever happens.</summary>
    InvalidRequest,
    /// <summary><c>request-too-large</c>: the request line would be over the 8 MiB limit. Checked before sending.</summary>
    RequestTooLarge,
    /// <summary><c>transform-failed</c>: the rewrite threw, which is a bug in mjml-tailwind.</summary>
    TransformFailed,
    /// <summary><c>mjml-missing</c>: HTML was asked for, but the <c>mjml</c> npm package isn't installed.</summary>
    MjmlMissing,
    /// <summary><c>render-failed</c>: <c>mjml</c> rejected the rewritten template.</summary>
    RenderFailed,
}
