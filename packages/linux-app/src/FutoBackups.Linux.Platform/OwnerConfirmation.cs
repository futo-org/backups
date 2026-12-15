using FutoBackups.Core.Models;
using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Platform;

public static class OwnerConfirmation
{
    public static async Task<OwnerCheck> CheckAsync(Func<string, Task<bool>> confirm, string reason, Func<Task<bool>> backAtWindow)
    {
        try
        {
            if (!await confirm(reason).ConfigureAwait(false)) return OwnerCheck.Declined;
        }
        catch (Exception error) when (error is SnapshotHelperUnavailableException or SnapshotHelperRefusedException or SnapshotHelperLostException)
        {
            return OwnerCheck.Unavailable;
        }

        return await backAtWindow().ConfigureAwait(false) ? OwnerCheck.Confirmed : OwnerCheck.Declined;
    }
}
