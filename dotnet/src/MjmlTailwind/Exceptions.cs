namespace MjmlTailwind;

/// <summary>
/// The base of every exception this package throws for a failure of the host process, as opposed
/// to a problem with the template (diagnostics) or the request (<see cref="TransformResult.Error"/>).
/// </summary>
public class MjmlTailwindException : Exception
{
    /// <summary>Creates the exception.</summary>
    public MjmlTailwindException(string message, Exception? innerException = null, string? stderr = null)
        : base(WithStderr(message, stderr), innerException) => Stderr = string.IsNullOrWhiteSpace(stderr) ? null : stderr;

    /// <summary>The last lines the process wrote to stderr, when there were any.</summary>
    public string? Stderr { get; }

    static string WithStderr(string message, string? stderr) =>
        string.IsNullOrWhiteSpace(stderr) ? message : $"{message}{Environment.NewLine}stderr:{Environment.NewLine}{stderr.TrimEnd()}";
}

/// <summary><c>mjml-tailwind serve</c> couldn't start: not found, exited before its ready line, or too slow to print it.</summary>
public sealed class MjmlTailwindStartException(string message, Exception? innerException = null, string? stderr = null)
    : MjmlTailwindException(message, innerException, stderr);

/// <summary>
/// The process broke the protocol (a line that isn't a response, or a response whose id doesn't
/// match the oldest request waiting), or speaks a protocol version this package doesn't know.
/// The process is killed and every request waiting on it fails with this exception.
/// </summary>
public sealed class MjmlTailwindProtocolException(string message, Exception? innerException = null, string? stderr = null)
    : MjmlTailwindException(message, innerException, stderr);

/// <summary>The process exited, or its pipes broke, before answering the request.</summary>
public sealed class MjmlTailwindProcessExitedException(string message, int? exitCode, Exception? innerException = null, string? stderr = null)
    : MjmlTailwindException(message, innerException, stderr)
{
    /// <summary>The process's exit code, when it had exited.</summary>
    public int? ExitCode { get; } = exitCode;
}

/// <summary>
/// No <c>serve</c> process can take the request: none has started, every one is waiting to
/// restart, or restarts were exhausted. <see cref="Exception.InnerException"/> is the last failure.
/// </summary>
public sealed class MjmlTailwindUnavailableException(string message, Exception? innerException = null)
    : MjmlTailwindException(message, innerException);

/// <summary>Thrown by <see cref="TransformResult.EnsureOk"/>: the template has errors, or the request failed.</summary>
public sealed class MjmlTailwindTransformException(TransformResult result) : MjmlTailwindException(Describe(result))
{
    /// <summary>The result that wasn't <see cref="TransformResult.Ok"/>.</summary>
    public TransformResult Result { get; } = result;

    static string Describe(TransformResult result)
    {
        if (result.Error is { } error) return $"mjml-tailwind failed: {error}";
        var failing = result.Diagnostics.Where(d => d.Severity != DiagnosticSeverity.Info).ToList();
        return $"mjml-tailwind found {failing.Count} problem(s):{Environment.NewLine}{string.Join(Environment.NewLine, failing)}";
    }
}
