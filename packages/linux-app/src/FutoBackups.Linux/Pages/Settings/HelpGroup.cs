using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Pages.Settings;

public static class HelpGroup
{
    public const string ActionGroup = "settings";

    public static Adw.PreferencesGroup Create(SettingsContext context, Gtk.Widget actionHost)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-help", Text.SettingsHelp);

        var getSupport = Gio.SimpleAction.New("get-support", null);
        bindings.Action(getSupport, settings.GetSupportCommand);
        var reportIssue = Gio.SimpleAction.New("report-issue", null);
        bindings.Action(reportIssue, settings.ReportIssueCommand);
        var actions = Gio.SimpleActionGroup.New();
        actions.AddAction(getSupport);
        actions.AddAction(reportIssue);
        actionHost.InsertActionGroup(ActionGroup, actions);

        var menu = Gio.Menu.New();
        menu.Append(Text.SettingsGetSupport, $"{ActionGroup}.get-support");
        menu.Append(Text.SettingsReportIssue, $"{ActionGroup}.report-issue");
        var open = Adw.SplitButton.New();
        open.SetLabel(Text.SettingsOpenHelp);
        open.SetDropdownTooltip(Text.SettingsHelp);
        open.SetMenuModel(menu);
        open.SetValign(Gtk.Align.Center);
        void Clicked(Adw.SplitButton sender, EventArgs args)
        {
            if (settings.OpenHelpCommand.CanExecute(null))
            {
                settings.OpenHelpCommand.Execute(null);
            }
        }

        open.OnClicked += Clicked;
        bindings.OnDispose(() => open.OnClicked -= Clicked);

        var help = Rows.Action(Text.CommonAppHelp, Text.SettingsHelpHint);
        help.AddSuffix(open);
        group.Add(help);
        return group;
    }
}
