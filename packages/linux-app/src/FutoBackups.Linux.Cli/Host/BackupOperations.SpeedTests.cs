using System.Text.Json;

using FutoBackups.Core;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed partial class BackupOperations
{
    public async Task<SpeedTestResult> TestSpeedAsync(Action<SpeedTestEvent> progress, CancellationToken cancellation)
    {
        RequireSession();
        if (model.SpeedTestRefusal is { } refusal) throw new CommandFailure(ExitCode.Busy, Verbs.Busy, refusal);
        try
        {
            return await model.TestSpeedAsync(SpeedTestTrigger.Manual, progress, cancellation);
        }
        catch (EngineException error) when (error.Error == EngineError.Busy)
        {
            throw Busy();
        }
        catch (SpeedTestException error)
        {
            RequireSession();
            throw new CommandFailure(SpeedTestExit(error.Failure), JsonNamingPolicy.KebabCaseLower.ConvertName(error.Failure.ToString()), error.Message);
        }
        catch (Exception error) when (!ErrorMessage.IsCancellation(error))
        {
            var detail = model.Describe(error);
            RequireSession();
            throw CommandFailure.Failed(Message(detail));
        }
    }

    public async Task<byte[]> DrawSpeedTestAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation)
    {
        try
        {
            return await model.DrawSpeedTestAsync(result, theme, cancellation);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            throw CommandFailure.Failed(Text.SpeedTestImageFailed);
        }
    }

    private static int SpeedTestExit(SpeedTestFailure failure) => failure is SpeedTestFailure.AlreadyQueued or SpeedTestFailure.Cooldown
        or SpeedTestFailure.QueueFull or SpeedTestFailure.BackupStarted or SpeedTestFailure.RestoreStarted ? ExitCode.Busy : ExitCode.Failed;
}
