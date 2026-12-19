using System.ComponentModel;
using System.Diagnostics;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record ProcessResult(int ExitCode, string Output);

internal delegate Task<ProcessResult?> LaunchProcess(string executable, IReadOnlyList<string> arguments, CancellationToken cancellation);

internal static class ProcessLauncher
{
    public static Task<ProcessResult?> RunAsync(string executable, IReadOnlyList<string> arguments, CancellationToken cancellation) =>
        RunAsync(executable, arguments, CliConstants.DiagnosticTimeout, cancellation);

    public static Task<ProcessResult?> StartServiceAsync(string executable, IReadOnlyList<string> arguments, CancellationToken cancellation) =>
        RunAsync(executable, arguments, TimeSpan.FromMinutes(2), cancellation);

    private static async Task<ProcessResult?> RunAsync(string executable, IReadOnlyList<string> arguments, TimeSpan timeout, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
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
                var output = process.StandardOutput.ReadToEndAsync(cancellation);
                var drained = Task.WhenAll(output, process.StandardError.BaseStream.CopyToAsync(Stream.Null, cancellation), process.WaitForExitAsync(cancellation));
                await drained.WaitAsync(timeout, cancellation);
                return new ProcessResult(process.ExitCode, await output);
            }
            catch (Exception error) when (error is TimeoutException or OperationCanceledException)
            {
                if (!process.HasExited) process.Kill();
                cancellation.ThrowIfCancellationRequested();
                return null;
            }
        }
        catch (Exception error) when (error is Win32Exception or IOException or InvalidOperationException)
        {
            cancellation.ThrowIfCancellationRequested();
            return null;
        }
    }
}
