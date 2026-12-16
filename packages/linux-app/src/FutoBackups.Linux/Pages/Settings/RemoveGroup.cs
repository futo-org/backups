using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class RemoveGroup
{
    public const string UnlinkRow = "settings-unlink";
    public const string DeleteBackupRow = "settings-delete-backup";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var group = SettingsContext.Group("settings-remove", Text.SettingsRemoveThisPc);
        context.Bindings.Sensitive(group, settings, nameof(SettingsViewModel.IsNotResetting), () => settings.IsNotResetting);

        var unlink = Rows.Action(Text.SettingsUnlinkTitle, Text.SettingsUnlinkHint);
        unlink.SetName(UnlinkRow);
        context.Activates(unlink, settings.UnlinkCommand, opensDialog: true);
        var delete = Rows.Action(Text.SettingsDeleteBackupTitle, Text.SettingsDeleteBackupHint);
        delete.SetName(DeleteBackupRow);
        context.Activates(delete, settings.DeleteBackupCommand, opensDialog: true);

        group.Add(unlink);
        group.Add(delete);
        return group;
    }
}
