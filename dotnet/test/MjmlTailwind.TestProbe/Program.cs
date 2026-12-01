// Starts a client with a pool of two, prints the pids of its serve processes on one line, then
// waits to be killed. The orphan test kills this process with SIGKILL, so no .NET code runs at
// exit, and checks that the Node processes go anyway.
using System.Diagnostics;
using System.Globalization;
using MjmlTailwind;

var client = new MjmlTailwindClient(new MjmlTailwindOptions { CliPath = args[0], PoolSize = 2 });
await client.StartAsync();
await client.TransformAsync("<mjml><mj-body></mj-body></mjml>");

// The client doesn't expose its pids; its children are this process's only children.
using var pgrep = Process.Start(new ProcessStartInfo("pgrep", ["-P", Environment.ProcessId.ToString(CultureInfo.InvariantCulture)]) { RedirectStandardOutput = true })!;
var pids = (await pgrep.StandardOutput.ReadToEndAsync()).Split('\n', StringSplitOptions.RemoveEmptyEntries);
await pgrep.WaitForExitAsync();
Console.WriteLine(string.Join(',', pids.Where(p => p != pgrep.Id.ToString(CultureInfo.InvariantCulture))));
await Task.Delay(Timeout.Infinite);
