using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Restic;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.SpeedTests;

public sealed record SpeedTestRequest(Uri ApiRoot, string AccessToken, int Connections, SpeedTestTrigger Trigger);

public enum SpeedTestImageTheme
{
    Dark,
    Light,
}

public interface ISpeedTestRunning
{
    Task<SpeedTestResult> RunAsync(SpeedTestRequest request, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default);

    Task<byte[]> DrawAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default);
}

public sealed record SpeedTestTimeouts
{
    public TimeSpan Started { get; init; } = TimeSpan.FromSeconds(10);

    public TimeSpan Silence { get; init; } = TimeSpan.FromMinutes(1);

    public TimeSpan Exit { get; init; } = TimeSpan.FromSeconds(3);

    public TimeSpan Image { get; init; } = TimeSpan.FromSeconds(15);
}

public sealed class SpeedTestRunner(ResticProxyCommand command, SpeedTestTimeouts? timeouts = null, TimeProvider? clock = null, Action<string>? onLog = null) : ISpeedTestRunning
{
    private const int CancelledExitCode = 130;

    private readonly SpeedTestTimeouts timeouts = timeouts ?? new();
    private readonly TimeProvider clock = clock ?? TimeProvider.System;

    public async Task<SpeedTestResult> RunAsync(SpeedTestRequest request, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        string[] arguments = ["speed-test", "--connections", request.Connections.ToString(CultureInfo.InvariantCulture), "--cancel-on-stdin-close"];
        var start = command.Prepare(request.Trigger == SpeedTestTrigger.Automatic ? [.. arguments, "--automatic"] : arguments);
        start.Environment["RESTIC_PROXY_API_URL"] = request.ApiRoot.AbsoluteUri.TrimEnd('/');
        start.Environment["RESTIC_PROXY_DEFAULT_SESSION_TOKEN"] = request.AccessToken;

        using var process = Start(start);
        try
        {
            return await FollowAsync(process, onEvent, cancellation);
        }
        catch (SpeedTestException error) when (error.Failure == SpeedTestFailure.UpdateNeeded)
        {
            ResticProxyCommand.Kill(process);
            throw;
        }
        finally
        {
            await StopAsync(process);
        }
    }

    public async Task<byte[]> DrawAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default)
    {
        using var process = Start(command.Prepare("speed-test-image", "--theme", theme == SpeedTestImageTheme.Light ? "light" : "dark"));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeouts.Image);
        try
        {
            using var image = new MemoryStream();
            var drawing = process.StandardOutput.BaseStream.CopyToAsync(image, deadline.Token);
            await SendAsync(process, result.Json, deadline.Token);
            await drawing;
            await process.WaitForExitAsync(deadline.Token);
            return process.ExitCode == 0 && image.Length > 0 ? image.ToArray() : throw new PlainMessageException(Text.SpeedTestImageFailed);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            throw new PlainMessageException(Text.SpeedTestImageFailed);
        }
        finally
        {
            ResticProxyCommand.Kill(process);
        }
    }

    private Process Start(ProcessStartInfo start)
    {
        try
        {
            var process = ResticProxyCommand.Start(start);
            _ = ResticProxyCommand.ForwardLogAsync(process.StandardError, onLog);
            return process;
        }
        catch (ResticProxyException)
        {
            throw new SpeedTestException(SpeedTestFailure.CouldNotStart);
        }
    }

    private static async Task SendAsync(Process process, string text, CancellationToken cancellation)
    {
        try
        {
            await process.StandardInput.WriteAsync(text.AsMemory(), cancellation);
            process.StandardInput.Close();
        }
        catch (IOException)
        {
        }
    }

    private async Task<SpeedTestResult> FollowAsync(Process process, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        await WaitForStartAsync(process, onEvent, cancellation);
        while (true)
        {
            switch (await NextAsync(process, timeouts.Silence, SpeedTestFailure.Interrupted, cancellation))
            {
                case SpeedTestEvent.Finished finished:
                    return finished.Result;
                case SpeedTestEvent.Failed failed:
                    throw new SpeedTestException(failed.Failure, failed.RetryAfter);
                case { } happened:
                    onEvent(happened);
                    break;
            }
        }
    }

    private async Task WaitForStartAsync(Process process, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        var launchedAt = clock.GetTimestamp();
        while (true)
        {
            var left = timeouts.Started - clock.GetElapsedTime(launchedAt);
            if (left <= TimeSpan.Zero) throw new SpeedTestException(SpeedTestFailure.UpdateNeeded);
            if (await NextAsync(process, left, SpeedTestFailure.UpdateNeeded, cancellation) is not SpeedTestEvent.Started started) continue;
            onEvent(started);
            return;
        }
    }

    private async Task<SpeedTestEvent?> NextAsync(Process process, TimeSpan limit, SpeedTestFailure onSilence, CancellationToken cancellation)
    {
        var askedAt = clock.GetUtcNow();
        string? line;
        try
        {
            line = await process.StandardOutput.ReadLineAsync(CancellationToken.None).AsTask().WaitAsync(limit, clock, cancellation);
        }
        catch (TimeoutException)
        {
            throw new SpeedTestException(onSilence);
        }

        if (line is null) throw await EndedEarlyAsync(process, cancellation);
        var sleptMeanwhile = clock.GetUtcNow() - askedAt > limit;
        if (sleptMeanwhile) throw new SpeedTestException(SpeedTestFailure.Interrupted);
        return SpeedTestLine.Parse(line);
    }

    private async Task<Exception> EndedEarlyAsync(Process process, CancellationToken cancellation)
    {
        var wasCancelled = await ExitsAsync(process, cancellation) && process.ExitCode == CancelledExitCode;
        return wasCancelled ? new OperationCanceledException() : new SpeedTestException(SpeedTestFailure.Stopped);
    }

    private async Task StopAsync(Process process)
    {
        try
        {
            process.StandardInput.Close();
        }
        catch (IOException)
        {
        }

        if (await ExitsAsync(process, CancellationToken.None)) return;
        ResticProxyCommand.Kill(process);
        await ExitsAsync(process, CancellationToken.None);
    }

    private async Task<bool> ExitsAsync(Process process, CancellationToken cancellation)
    {
        try
        {
            await process.WaitForExitAsync(cancellation).WaitAsync(timeouts.Exit, clock, cancellation);
            return true;
        }
        catch (TimeoutException)
        {
            return false;
        }
    }
}
