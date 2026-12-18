using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class RemoveGroup
{
    public const string UnlinkRow = "settings-unlink";
    public const string DeleteBackupRow = "settings-delete-backup";
    public const string DeleteS3BackupRow = "settings-delete-s3-backup";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var group = SettingsContext.Group("settings-remove", Text.SettingsRemoveThisPc);
        context.Bindings.Sensitive(group, settings, nameof(SettingsViewModel.IsNotResetting), () => settings.IsNotResetting);

        var bindings = context.Bindings;
        var unlink = Rows.Action(Text.SettingsUnlinkTitle, settings.UnlinkHint);
        unlink.SetName(UnlinkRow);
        bindings.On(settings, nameof(SettingsViewModel.UnlinkHint), () => unlink.SetSubtitle(settings.UnlinkHint));
        context.Activates(unlink, settings.UnlinkCommand, opensDialog: true);

        var delete = Rows.Action(settings.DeleteFutoTitle, settings.DeleteFutoHint);
        delete.SetName(DeleteBackupRow);
        bindings.On(settings, [nameof(SettingsViewModel.DeleteFutoTitle), nameof(SettingsViewModel.DeleteFutoHint)], () =>
        {
            delete.SetTitle(settings.DeleteFutoTitle);
            delete.SetSubtitle(settings.DeleteFutoHint);
        });
        bindings.Visible(delete, settings, nameof(SettingsViewModel.IsFutoOn), () => settings.IsFutoOn);
        context.Activates(delete, settings.DeleteBackupCommand, opensDialog: true);

        var deleteS3 = Rows.Action(settings.DeleteS3Title, settings.DeleteS3Hint);
        deleteS3.SetName(DeleteS3BackupRow);
        bindings.On(settings, [nameof(SettingsViewModel.DeleteS3Title), nameof(SettingsViewModel.DeleteS3Hint)], () =>
        {
            deleteS3.SetTitle(settings.DeleteS3Title);
            deleteS3.SetSubtitle(settings.DeleteS3Hint);
        });
        bindings.Visible(deleteS3, settings, nameof(SettingsViewModel.IsS3On), () => settings.IsS3On);
        context.Activates(deleteS3, settings.DeleteS3BackupCommand, opensDialog: true);

        group.Add(unlink);
        group.Add(delete);
        group.Add(deleteS3);
        return group;
    }
}
