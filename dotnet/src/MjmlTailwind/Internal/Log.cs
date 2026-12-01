using Microsoft.Extensions.Logging;

namespace MjmlTailwind.Internal;

internal static partial class Log
{
    [LoggerMessage(1, LogLevel.Information, "mjml-tailwind serve {Version} ready (pid {Pid}, protocol {Protocol})")]
    public static partial void Ready(ILogger logger, string version, int pid, int protocol);

    [LoggerMessage(2, LogLevel.Warning, "mjml-tailwind (pid {Pid}) stderr: {Line}")]
    public static partial void Stderr(ILogger logger, int pid, string line);

    [LoggerMessage(3, LogLevel.Warning, "mjml-tailwind serve (pid {Pid}) stopped serving")]
    public static partial void Exited(ILogger logger, int pid, Exception reason);

    [LoggerMessage(4, LogLevel.Warning, "mjml-tailwind serve failed to start")]
    public static partial void StartFailed(ILogger logger, Exception reason);

    [LoggerMessage(5, LogLevel.Information, "Restarting mjml-tailwind serve in {Delay} (consecutive failure {Failures} of at most {Max})")]
    public static partial void Restarting(ILogger logger, TimeSpan delay, int failures, int max);

    [LoggerMessage(6, LogLevel.Error, "mjml-tailwind serve failed {Failures} times in a row; no more restarts")]
    public static partial void GaveUp(ILogger logger, int failures, Exception lastFailure);

    [LoggerMessage(7, LogLevel.Warning, "mjml-tailwind serve isn't available, so each request now runs the one-off CLI, which is far slower")]
    public static partial void FallingBack(ILogger logger, Exception reason);

    [LoggerMessage(8, LogLevel.Warning, "mjml-tailwind serve (pid {Pid}) didn't exit within {Timeout} of its stdin closing; killing it")]
    public static partial void KilledOnStop(ILogger logger, int pid, TimeSpan timeout);

    [LoggerMessage(9, LogLevel.Debug, "mjml-tailwind serve (pid {Pid}) stopped")]
    public static partial void Stopped(ILogger logger, int pid);
}
