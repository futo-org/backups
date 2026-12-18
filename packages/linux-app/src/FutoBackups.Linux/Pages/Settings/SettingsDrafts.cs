using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public sealed class SettingsDrafts(
    IReadOnlyList<TextSetting> committedOnLeave,
    Action hideRecoveryKey,
    IReadOnlyList<(string Name, Func<bool> IsUnsaved)>? checks = null,
    Func<Task>? pendingSave = null)
{
    private bool shown;

    public static SettingsDrafts For(SettingsViewModel settings) => new(
        [settings.Name, settings.Limit],
        settings.HideRecoveryKey,
        [
            ("backup name", settings.Name.IsUnsaved),
            ("upload limit", settings.Limit.IsUnsaved),
            ("quiet hours", settings.HasUnsavedQuietHours),
            ("retention rules", () => settings.Retention.IsDirty),
        ],
        () => Task.WhenAll(settings.WaitForQuietHoursAsync(), settings.WaitForRetentionAsync(),
            settings.Retention.ApplyCommand.ExecutionTask ?? Task.CompletedTask));

    public IReadOnlyList<string> Unsaved() => [.. (checks ?? []).Where(check => check.IsUnsaved()).Select(check => check.Name)];

    public static Task CommitAsync(TextSetting setting) => setting.ApplyCommand.ExecuteAsync(null);

    public void Shown() => shown = true;

    public void RevealedKeyChanged(bool revealed, bool visible)
    {
        if (revealed && !(shown && visible))
        {
            hideRecoveryKey();
        }
    }

    public Task CommitAllAsync() =>
        Task.WhenAll(committedOnLeave.Select(CommitAsync).Append(pendingSave?.Invoke() ?? Task.CompletedTask));

    public Task LeaveAsync()
    {
        shown = false;
        var commits = CommitAllAsync();
        hideRecoveryKey();
        return commits;
    }
}
