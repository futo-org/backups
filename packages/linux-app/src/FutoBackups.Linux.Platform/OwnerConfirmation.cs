using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Platform;

public static class OwnerConfirmation
{
    private const string SpawnErrorPrefix = "org.freedesktop.DBus.Error.Spawn.";

    private static readonly string[] CannotAskErrors =
    [
        SnapshotHelper.NoAgentError,
        "org.freedesktop.DBus.Error.ServiceUnknown",
        "org.freedesktop.DBus.Error.NameHasNoOwner",
        "org.freedesktop.DBus.Error.UnknownMethod",
        "org.freedesktop.DBus.Error.UnknownInterface",
        "org.freedesktop.DBus.Error.UnknownObject",
    ];

    public static async Task<OwnerCheck> CheckAsync(Func<string, Task<bool>> confirm, string reason, Func<Task<bool>> backAtWindow, Func<Task<bool>>? revealWithoutCheck = null)
    {
        try
        {
            if (!await confirm(reason).ConfigureAwait(false)) return OwnerCheck.Declined;
        }
        catch (SnapshotHelperUnavailableException error) when (revealWithoutCheck is not null && reason == Text.KeyWantsToShow && CannotAsk(error))
        {
            if (!await revealWithoutCheck().ConfigureAwait(false)) return OwnerCheck.Declined;
        }
        catch (Exception error) when (error is SnapshotHelperUnavailableException or SnapshotHelperRefusedException or SnapshotHelperLostException)
        {
            return OwnerCheck.Unavailable;
        }

        return await backAtWindow().ConfigureAwait(false) ? OwnerCheck.Confirmed : OwnerCheck.Declined;
    }

    public static bool CannotAsk(SnapshotHelperUnavailableException error) =>
        error.ErrorName is { } name && (CannotAskErrors.Contains(name) || name.StartsWith(SpawnErrorPrefix, StringComparison.Ordinal));
}
