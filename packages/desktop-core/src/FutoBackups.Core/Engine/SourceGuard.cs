using System.Globalization;

using FutoBackups.Core.Restic;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

public sealed class SourceGuard(IResticExecuting helper, string stateDirectory)
{
    public async Task CheckRetentionAsync(string repositoryId, IReadOnlyList<string> folders, IEnumerable<string> excludes, ResticContext context, string? snapshot, BackupSummary? summary, CancellationToken cancellation)
    {
        if (summary is null || snapshot is null) throw new PlainMessageException("Cannot verify the backup summary. Keeping previous snapshots.");
        var command = new ResticInvocation(
            ["check-retention", stateDirectory, repositoryId, string.Concat(excludes.Order(StringComparer.Ordinal).Select(value => $"{value.Length}:{value}")), snapshot, context.CacheDirectory,
                summary.TotalFilesProcessed.ToString(CultureInfo.InvariantCulture), summary.TotalBytesProcessed.ToString(CultureInfo.InvariantCulture), .. folders],
            ResticCommand.Snapshots(context).Environment);
        var result = await helper.RunAsync(command, cancellation: cancellation);
        if (result.ExitCode != 0) throw new PlainMessageException(result.Stderr.Trim());
    }

    public async Task<string> CheckAsync(string repositoryId, IReadOnlyList<string> folders, IEnumerable<string> excludes, string before, CancellationToken cancellation)
    {
        var command = new ResticInvocation(["check-sources", stateDirectory, repositoryId, before, .. excludes.SelectMany(rule => new[] { "--exclude", rule }), .. folders], new Dictionary<string, string>());
        var result = await helper.RunAsync(command, cancellation: cancellation);
        var stamp = result.Stdout.Trim();
        if (result.ExitCode != 0 || stamp.Length != 64) throw new PlainMessageException(result.Stderr.Trim());
        return stamp;
    }
}
