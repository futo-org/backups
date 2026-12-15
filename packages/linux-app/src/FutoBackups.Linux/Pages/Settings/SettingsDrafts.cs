using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public sealed class SettingsDrafts(IReadOnlyList<TextSetting> committedOnLeave, Action hideRecoveryKey)
{
    private bool shown;

    public static SettingsDrafts For(SettingsViewModel settings) => new([settings.Name, settings.Limit], settings.HideRecoveryKey);

    public static Task CommitAsync(TextSetting setting) => setting.ApplyCommand.ExecuteAsync(null);

    public void Shown() => shown = true;

    public void RevealedKeyChanged(bool revealed, bool visible)
    {
        if (revealed && !(shown && visible))
        {
            hideRecoveryKey();
        }
    }

    public Task LeaveAsync()
    {
        shown = false;
        var commits = Task.WhenAll(committedOnLeave.Select(CommitAsync));
        hideRecoveryKey();
        return commits;
    }
}
