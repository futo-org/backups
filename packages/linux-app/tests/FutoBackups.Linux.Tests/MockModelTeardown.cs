using FutoBackups.Core.Models;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

internal static class MockModelTeardown
{
    public static async Task ShutDownAsync(IEnumerable<AppModel> models, string? previousTemporaryDirectory)
    {
        try
        {
            foreach (var model in models)
            {
                model.CancelBackupDeletion();
                await LocalReset.SettledAsync(model);
                await model.ShutDownAsync();
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable("TMPDIR", previousTemporaryDirectory);
        }
    }
}
