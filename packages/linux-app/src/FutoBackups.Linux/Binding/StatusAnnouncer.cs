using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Binding;

public sealed class StatusAnnouncer
{
    private static readonly Dictionary<string, HashSet<string>> ToldByCompletion = new()
    {
        [Text.RunBackupComplete] = [Text.StatusProtected],
        [Text.StatusBackedUpWithWarnings] = [Text.StatusBackedUpWithWarnings],
        [Text.StatusLastBackupFailed] = [Text.StatusLastBackupFailed, Text.StatusOffline],
        [Text.StatusOffline] = [Text.StatusOffline],
        [Text.StatusBackupCancelled] = [Text.StatusBackupCancelled],
        [Text.StatusBackupInterrupted] = [Text.StatusBackupInterrupted],
    };

    private string? heard;
    private string? completion;

    public static string CompletionAnnouncement(string title, string message, bool toastsAnnounceThemselves) =>
        toastsAnnounceThemselves ? message : title + ". " + message;

    public void CompletionShown(string title) => completion = title;

    public string? Settle(string title, bool showsMain)
    {
        var previous = heard;
        var told = completion is not null && ToldByCompletion.TryGetValue(completion, out var titles) && titles.Contains(title);
        heard = title;
        completion = null;
        return previous is not null && previous != title && showsMain && !told ? title : null;
    }
}
