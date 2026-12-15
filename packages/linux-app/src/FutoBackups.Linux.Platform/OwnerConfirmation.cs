using FutoBackups.Core.Models;
using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Platform;

public static class OwnerConfirmation
{
    public static async Task<OwnerCheck> CheckAsync(Func<string, Task<bool>> confirm, string reason)
    {
        try
        {
            return await confirm(reason).ConfigureAwait(false) ? OwnerCheck.Confirmed : OwnerCheck.Declined;
        }
        catch (Exception error) when (error is SnapshotHelperUnavailableException or SnapshotHelperRefusedException or SnapshotHelperLostException)
        {
            return OwnerCheck.Unavailable;
        }
    }
}
