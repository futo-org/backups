using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Pages.Settings;

public static class DiskSnapshotsGroup
{
    public const string GroupName = "settings-disk-snapshots";
    public const string ToggleRow = "settings-disk-snapshots-toggle";
    public const string HelperRow = "settings-disk-snapshot-helper";
    public const string SourceRowPrefix = "settings-disk-snapshot-source:";

    public static readonly Uri Help = new(Links.Help, "/getting-started/linux#disk-snapshots");

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var services = context.Services;
        var status = services.Snapshots;
        var bindings = context.Bindings;
        var group = SettingsContext.Group(GroupName, Text.SettingsDiskSnapshots);
        var spinner = Spinners.Create(16);
        group.SetHeaderSuffix(spinner);
        bindings.Visible(spinner, status, nameof(DiskSnapshotStatus.IsProbing), () => status.IsProbing);

        var toggle = Rows.Switch(Text.SettingsDiskSnapshotsToggle, Text.SettingsDiskSnapshotsHint);
        toggle.SetName(ToggleRow);
        bindings.Switch(toggle, status, nameof(DiskSnapshotStatus.IsEnabled), () => status.IsEnabled, status.SetEnabled);
        bindings.Sensitive(toggle, status, nameof(DiskSnapshotStatus.CanToggle), () => status.CanToggle);
        group.Add(toggle);

        var helper = Rows.Action(status.HelperProblem);
        helper.SetName(HelperRow);
        helper.AddPrefix(SettingsContext.Decoration(LinuxIcons.Warning, "warning"));
        var learnMore = SettingsContext.Button(Text.CommonLearnMore);
        bindings.Clicked(learnMore, () => services.Browser.Open(Help));
        context.WhenCompact(compact =>
        {
            if (compact)
            {
                learnMore.SetIconName(LinuxIcons.LearnMore[0]);
                learnMore.SetTooltipText(Text.CommonLearnMore);
            }
            else
            {
                learnMore.SetLabel(Text.CommonLearnMore);
                learnMore.SetTooltipText(null);
            }

            A11y.Rename(learnMore, Text.CommonLearnMore);
        });
        helper.AddSuffix(learnMore);
        bindings.On(status, [nameof(DiskSnapshotStatus.ShowsHelperProblem), nameof(DiskSnapshotStatus.HelperProblem)], () =>
        {
            helper.SetTitle(status.HelperProblem);
            helper.SetVisible(status.ShowsHelperProblem);
        });
        group.Add(helper);

        var sources = new Reconciler<SnapshotSourceGroup, (string, SnapshotLineKind, string), Adw.ActionRow>(
            PreferencesGroupRows.For<Adw.ActionRow>(group, () => toggle),
            source => (source.Filesystem, source.Kind, source.Status),
            source => SourceRow(source, services.Model.Home),
            (row, source) =>
            {
                var subtitle = source.Subtitle(services.Model.Home);
                if (row.GetSubtitle() != subtitle)
                {
                    row.SetSubtitle(subtitle);
                }
            });
        bindings.On(status, nameof(DiskSnapshotStatus.Groups), () => sources.Reconcile(status.Groups));
        return group;
    }

    private static Adw.ActionRow SourceRow(SnapshotSourceGroup source, string home)
    {
        var row = Rows.Action(source.Filesystem, source.Subtitle(home));
        row.SetName(SourceRowPrefix + source.Filesystem);
        row.SetSubtitleSelectable(true);
        row.AddPrefix(source.Kind switch
        {
            SnapshotLineKind.Snapshot => SettingsContext.Decoration(LinuxIcons.SnapshotSource),
            SnapshotLineKind.Live => SettingsContext.Decoration(LinuxIcons.SnapshotSource, "dim-label"),
            _ => SettingsContext.Decoration(LinuxIcons.SkippedSource, "warning"),
        });
        return row;
    }
}
