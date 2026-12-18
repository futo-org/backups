using System.ComponentModel;
using System.Diagnostics;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record ProcessResult(int ExitCode, string Output);

internal delegate Task<ProcessResult?> LaunchProcess(string executable, IReadOnlyList<string> arguments);

internal static class ProcessLauncher
{
    public static async Task<ProcessResult?> RunAsync(string executable, IReadOnlyList<string> arguments)
    {
        var start = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in arguments) start.ArgumentList.Add(argument);

        try
        {
            using var process = Process.Start(start);
            if (process is null) return null;

            try
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var drained = Task.WhenAll(output, process.StandardError.BaseStream.CopyToAsync(Stream.Null), process.WaitForExitAsync());
                await drained.WaitAsync(CliConstants.DiagnosticTimeout);
                return new ProcessResult(process.ExitCode, await output);
            }
            catch (TimeoutException)
            {
                if (!process.HasExited) process.Kill();
                return null;
            }
        }
        catch (Exception error) when (error is Win32Exception or IOException or InvalidOperationException)
        {
            return null;
        }
    }
}
