using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Pages.Settings;

public static class AboutGroup
{
    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var group = SettingsContext.Group("settings-about", Text.SettingsAbout);
        var licences = Rows.Action(Text.SettingsLicences, Text.SettingsLicencesHint);
        context.Activates(licences, context.Settings.ViewLicencesCommand);
        group.Add(licences);
        return group;
    }
}
