using System.Text.Json;

using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed partial class OperationCommand
{
    private async Task<OperationReply> SpeedTestAsync(BackupOperations operations, CancellationToken cancellation)
    {
        var image = command.Value(Verbs.Image) is { } path ? ImagePath(path) : null;
        var display = new SpeedTestDisplay(terminal, command.Json);
        display.Introduce();
        SpeedTestResult result;
        try
        {
            result = await operations.TestSpeedAsync(display.Show, cancellation);
        }
        finally
        {
            display.Clear();
        }

        using var document = JsonDocument.Parse(result.Json);
        var reply = output.Result(document.RootElement.Clone(), Json.SpeedTest, HumanRenderer.SpeedTestLines(result));
        return image is null ? reply : reply with
        {
            WriteAsync = async () =>
            {
                await reply.WriteAsync();
                var theme = command.Value(Verbs.Theme) == Verbs.Light ? SpeedTestImageTheme.Light : SpeedTestImageTheme.Dark;
                await SaveImageAsync(image, await operations.DrawSpeedTestAsync(result, theme, cancellation), cancellation);
                if (!command.Json) await terminal.Output.WriteLineAsync(Safe(Format(Text.CliSpeedTestImageSaved, image)));
            },
        };
    }

    private static string ImagePath(string path)
    {
        var full = Path.GetFullPath(path);
        return Directory.Exists(Path.GetDirectoryName(full)) && PrivateStorage.IsReplaceableFile(full) ? full : throw CommandFailure.Usage(Text.CliSpeedTestImageFolder);
    }

    private static async Task SaveImageAsync(string path, byte[] image, CancellationToken cancellation)
    {
        try
        {
            await AtomicFile.WriteAsync(ImagePath(path), image, CliConstants.SharedFileMode, cancellation: cancellation);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw CommandFailure.Failed(Format(Text.SpeedTestImageNotSaved, error.Message));
        }
    }
}
