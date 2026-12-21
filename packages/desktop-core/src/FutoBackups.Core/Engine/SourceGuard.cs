using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

public sealed class SourceGuard(IResticExecuting helper, string stateDirectory)
{
    public async Task<string> CheckAsync(string repositoryId, IReadOnlyList<string> folders, IEnumerable<string> excludes, string before, CancellationToken cancellation)
    {
        var command = new ResticInvocation(["check-sources", stateDirectory, repositoryId, before, .. excludes.SelectMany(rule => new[] { "--exclude", rule }), .. folders], new Dictionary<string, string>());
        var result = await helper.RunAsync(command, cancellation: cancellation);
        var stamp = result.Stdout.Trim();
        if (result.ExitCode != 0 || stamp.Length != 64) throw new PlainMessageException(result.Stderr.Trim());
        return stamp;
    }
}
