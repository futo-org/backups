using System.Diagnostics;
using System.Text;

using FutoBackups.Core.Api;

namespace FutoBackups.Core.Restic;

public sealed record ResticProxyCommand(string Executable, IReadOnlyList<string> InheritedVariables, ClientHeaders Headers)
{
    internal ProcessStartInfo Prepare(params string[] arguments)
    {
        var start = new ProcessStartInfo(Executable, arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false),
            StandardOutputEncoding = Encoding.UTF8,
        };
        start.Environment.Clear();
        foreach (var name in InheritedVariables)
        {
            if (Environment.GetEnvironmentVariable(name) is { } value)
            {
                start.Environment[name] = value;
            }
        }

        start.Environment["RESTIC_PROXY_HOST"] = "127.0.0.1";
        start.Environment["RESTIC_PROXY_PORT"] = "0";
        start.Environment["RESTIC_PROXY_HEADERS"] = Headers.ProxySetting;
        start.Environment["LOG_FORMAT"] = "json";
        start.Environment["LOG_LEVEL"] = "info";
        return start;
    }

    internal static Process Start(ProcessStartInfo start)
    {
        try
        {
            return Process.Start(start) ?? throw new ResticProxyException("spawn failed");
        }
        catch (Exception error) when (error is not ResticProxyException)
        {
            throw new ResticProxyException(error.Message);
        }
    }

    internal static async Task ForwardLogAsync(StreamReader log, Action<string>? onLog)
    {
        while (await log.ReadLineAsync(CancellationToken.None) is { } line)
        {
            onLog?.Invoke(line);
        }
    }

    internal static void Kill(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                process.Kill(true);
            }
        }
        catch (InvalidOperationException)
        {
        }
    }
}
