using System.Diagnostics;
using System.Text;

namespace FutoBackups.ResticWrapper;

public sealed record ResticResult(int ExitCode, string Stdout, string Stderr);

public interface IResticExecuting
{
    Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default);
}

public sealed class ResticRunner(string executable, IReadOnlyList<string> inheritedVariables) : IResticExecuting
{
    public async Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        var start = new ProcessStartInfo(executable)
        {
            RedirectStandardInput = invocation.StopsOnStdinClose,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        if (invocation.CurrentDirectory is { } directory)
        {
            start.WorkingDirectory = directory;
        }

        foreach (var argument in invocation.Arguments)
        {
            start.ArgumentList.Add(argument);
        }

        start.Environment.Clear();
        foreach (var name in inheritedVariables)
        {
            if (Environment.GetEnvironmentVariable(name) is { } value)
            {
                start.Environment[name] = value;
            }
        }

        foreach (var (name, value) in invocation.Environment)
        {
            start.Environment[name] = value;
        }

        using var process = new Process { StartInfo = start };
        process.Start();
        var stdout = new StringBuilder();
        var reading = Task.Run(async () =>
        {
            while (await process.StandardOutput.ReadLineAsync(CancellationToken.None) is { } line)
            {
                if (invocation.RetainsStdout)
                {
                    stdout.AppendLine(line);
                }

                onLine?.Invoke(line);
            }
        }, CancellationToken.None);
        var stderr = process.StandardError.ReadToEndAsync(CancellationToken.None);
        var exited = process.WaitForExitAsync(CancellationToken.None);
        var killed = false;
        void Kill()
        {
            if (Stop(process)) killed = true;
        }

        void RequestStop()
        {
            if (invocation.StopsOnStdinClose && invocation.Kill.CanBeCanceled)
            {
                CloseInput(process);
            }
            else
            {
                Kill();
            }
        }

        await using (cancellation.Register(RequestStop))
        await using (invocation.Kill.Register(Kill))
        {
            var first = await Task.WhenAny(reading, exited);
            if (first == reading && reading.IsFaulted)
            {
                Stop(process);
            }

            await exited;
            await reading;
        }

        if (killed)
        {
            cancellation.ThrowIfCancellationRequested();
            invocation.Kill.ThrowIfCancellationRequested();
        }

        return new ResticResult(process.ExitCode, stdout.ToString(), await stderr);
    }

    private static void CloseInput(Process process)
    {
        try
        {
            process.StandardInput.Close();
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or ObjectDisposedException)
        {
        }
    }

    private static bool Stop(Process process)
    {
        try
        {
            if (process.HasExited) return false;
            process.Kill(true);
            return true;
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }
}
