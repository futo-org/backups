using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class ReadyPage : IFlowPage
{
    public const string RetentionRow = "flow-retention";

    private readonly FormPage scaffold;
    private readonly Gtk.Button backUpNow;

    public ReadyPage(FlowContext context)
    {
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Ready, Text.FlowStepReady, Text.FlowReadyTitle, Text.FlowReadySubtitle);
        var bindings = scaffold.Bindings;

        var folders = Rows.Action(Text.CommonFolders);
        folders.SetActivatable(false);
        folders.SetSubtitleLines(3);
        folders.AddPrefix(Prefix(LinuxIcons.SidebarFolders));
        var folderCount = Suffix("dim-label");
        folders.AddSuffix(folderCount);
        bindings.On(flow, nameof(FlowViewModel.ChosenFolders), () => folders.SetSubtitle(string.Join(", ", flow.ChosenFolders.Select(folder => Format.AbbreviatedPath(folder.Path, flow.Model.Home, PathStyle.Unix)))));
        bindings.Text(folderCount, flow, nameof(FlowViewModel.ReadyFolders), () => flow.ReadyFolders);

        var size = Rows.Action(Text.FlowEstimatedSize);
        size.SetActivatable(false);
        size.AddPrefix(Prefix(LinuxIcons.ProtectedTile));
        var sizeText = Suffix("dim-label", "numeric");
        size.AddSuffix(sizeText);
        bindings.Text(sizeText, flow, nameof(FlowViewModel.ChoiceTotal), () => flow.ChoiceTotal);

        var schedule = Rows.Action(Text.CommonSchedule, Text.FlowScheduleHint);
        schedule.SetActivatable(false);
        schedule.AddPrefix(Prefix(LinuxIcons.NextBackupTile));
        var scheduleText = Suffix("dim-label");
        scheduleText.SetWrap(true);
        scheduleText.SetMaxWidthChars(24);
        scheduleText.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
        scheduleText.SetJustify(Gtk.Justification.Right);
        scheduleText.SetXalign(1);
        schedule.AddSuffix(scheduleText);
        bindings.Text(scheduleText, flow, nameof(FlowViewModel.ReadySchedule), () => flow.ReadySchedule);

        var labels = Gtk.StringList.New([.. FlowViewModel.RetentionLabels]);
        var retention = Rows.Combo(Text.FlowKeepSnapshots, null, labels);
        retention.SetName(RetentionRow);
        retention.SetUseSubtitle(false);
        retention.AddPrefix(Prefix(LinuxIcons.SnapshotsTile));
        var retentionEffect = Gtk.Label.New(null);
        retentionEffect.AddCssClass("caption");
        retentionEffect.AddCssClass("dim-label");
        retentionEffect.SetWrap(true);
        retentionEffect.SetXalign(0);
        retentionEffect.SetMarginStart(12);
        retentionEffect.SetMarginEnd(12);
        bindings.On(flow, nameof(FlowViewModel.RetentionEffect), () =>
        {
            retentionEffect.SetText(flow.RetentionEffect);
            A11y.Description(retention, flow.RetentionEffect);
        });
        bindings.Selected(retention, flow, nameof(FlowViewModel.RetentionIndex), () => flow.RetentionIndex, value => flow.RetentionIndex = value);
        bindings.Sensitive(retention, flow, nameof(FlowViewModel.CanChooseRetention), () => flow.CanChooseRetention);

        var summary = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        summary.Append(List(folders, size, schedule, retention));
        summary.Append(retentionEffect);

        var openAtLogin = Rows.Switch(Text.FlowOpenAtLogin);
        bindings.Switch(openAtLogin, flow, nameof(FlowViewModel.OpenAtLogin), () => flow.OpenAtLogin, value => flow.OpenAtLogin = value);
        UpdateSwitch = Rows.Switch(Text.CommonCheckForUpdatesAutomatically);
        bindings.Switch(UpdateSwitch, flow, nameof(FlowViewModel.CheckForUpdates), () => flow.CheckForUpdates, value => flow.CheckForUpdates = value);
        bindings.Visible(UpdateSwitch, flow, nameof(FlowViewModel.UpdatesAvailable), () => flow.UpdatesAvailable);
        var options = List(openAtLogin, UpdateSwitch);

        backUpNow = FormPage.Pill(Text.CommonBackUpNow, suggested: true);
        bindings.Command(backUpNow, flow.FinishNowCommand, extra: () => !flow.FinishLaterCommand.IsRunning, extraSource: flow.FinishLaterCommand, extraNames: [nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning)]);
        var notNow = FormPage.Pill(Text.FlowNotNow);
        bindings.Command(notNow, flow.FinishLaterCommand, extra: () => !flow.FinishNowCommand.IsRunning, extraSource: flow.FinishNowCommand, extraNames: [nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning)]);
        var buttons = FormPage.Row(12, backUpNow, notNow);

        var form = scaffold.Form;
        form.Append(summary);
        form.Append(options);
        form.Append(buttons);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public Adw.SwitchRow UpdateSwitch { get; }

    public void Focus() => backUpNow.GrabFocus();

    public void Dispose() => scaffold.Dispose();

    private static Gtk.ListBox List(params Gtk.Widget[] rows)
    {
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        foreach (var row in rows)
        {
            list.Append(row);
        }

        return list;
    }

    private static Gtk.Image Prefix(string[] icon)
    {
        var image = LinuxIcons.Image(icon);
        A11y.Hidden(image);
        return image;
    }

    private static Gtk.Label Suffix(params string[] cssClasses)
    {
        var label = Gtk.Label.New(null);
        foreach (var cssClass in cssClasses)
        {
            label.AddCssClass(cssClass);
        }

        label.SetValign(Gtk.Align.Center);
        return label;
    }
}
