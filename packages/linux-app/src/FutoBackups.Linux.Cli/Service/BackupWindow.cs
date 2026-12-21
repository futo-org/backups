using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using XenoAtom.Terminal;
using XenoAtom.Terminal.UI;
using XenoAtom.Terminal.UI.Controls;
using XenoAtom.Terminal.UI.Input;
using XenoAtom.Terminal.UI.Layout;
using XenoAtom.Terminal.UI.Styling;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class BackupWindow
{
    private enum Page { Backups, History, Snapshots, Settings, Doctor, Account }

    private readonly Action<string[], Action<DashboardReply>> execute;
    private readonly TimeProvider clock;
    private readonly Action refresh;
    private readonly Action<string[]> foreground;
    private readonly State<StatusResult?> status = new(null);
    private readonly ListBox<string> backups = new();
    private readonly ListBox<string>[] lists;
    private readonly TabControl tabs;
    private readonly TextBlock notice = new(Text.CliDashboardPending);
    private readonly TextBlock instructions = new();
    private readonly Group[] groups;
    private bool connected;
    private bool changing;
    private int revision;

    public BackupWindow(Action<string[], Action<DashboardReply>> execute, Action refresh, Action<string[]> foreground, TimeProvider clock)
    {
        this.clock = clock;
        this.execute = execute;
        this.refresh = refresh;
        this.foreground = foreground;
        lists = [backups, new(), new(), new(), new(), new()];
        groups = [.. lists.Select(list => new Group().Content(list).Stretch())];
        groups[0].TopLeftText(Text.CliTuiList);
        foreach (var group in groups) group.Style(GroupStyle.Rounded);
        var overview = new DockLayout()
            .Content(groups[0])
            .Bottom(new ComputedVisual(Details));
        tabs = new TabControl(
            new TabPage(Text.CliTuiOverview, overview),
            new TabPage(Text.CliTuiHistory, groups[1]),
            new TabPage(Text.CliTuiSnapshots, groups[2]),
            new TabPage(Text.CliTuiSettings, groups[3]),
            new TabPage(Text.CliTuiDoctor, groups[4]),
            new TabPage(Text.CliTuiTools, groups[5]));
        tabs.AllowTabDragReorder = false;
        tabs.SelectionChanged((_, _) => Load());
        Root = new DockLayout()
            .Top(new Header(new TextBlock(Text.CliTuiBrand), null, new ComputedVisual(() => new TextBlock(Health()))))
            .Content(tabs)
            .Bottom(new VStack(instructions, notice,
                new Footer(new TextBlock(() => tabs.Bounds.Width < 68 ? Text.CliTuiCompact : Text.CliTuiNav))).Spacing(0));
        Root.KeyDown((_, e) => Key(e));
        Root.TextInput((_, e) =>
        {
            if (e.Text is "a" or "A") AddBackup();
            else if (Current == Page.Snapshots && e.Text is "r" or "R") Restore();
            else return;
            e.Handled = true;
        });
        instructions.Text = Text.CliTuiSetupKeys;
    }

    public Visual Root { get; }
    private Page Current => (Page)tabs.SelectedIndex;
    private ListBox<string> List => lists[tabs.SelectedIndex];
    private BackupStatusView? Selected => status.Value?.Backups?.ElementAtOrDefault(backups.SelectedIndex);
    private static TextBlock Label(string value) => new(Safe(value)) { Wrap = true };
    private static T? At<T>(T[] items, int index) where T : class => items.ElementAtOrDefault(index);

    public void Notify(string message) => notice.Text = Safe(message);

    public void Update(StatusResult state, bool live)
    {
        var first = status.Value is null;
        var selected = Selected?.Name;
        var connectionChanged = connected != live;
        var items = state.Backups ?? [];
        connected = live;
        var rows = state.SetUp ? items.Select(item => Safe(Format(Text.CliTuiCurrent, item.Name, item.Summary))).ToArray()
            : [Text.CliTuiSetup];
        if (!backups.Items.SequenceEqual(rows))
        {
            backups.Items.Clear();
            backups.Items.AddRange(rows);
        }
        backups.SelectedIndex = Math.Max(0, Array.FindIndex(items, item => item.Name == selected));
        status.Value = state;
        groups[0].TopRightText(new TextBlock(Format(Text.CliTuiCount, items.Count(item => item.Activity is not null), items.Length)));
        if (first || selected != Selected?.Name)
        {
            Notify(live ? Text.CliTuiReady : Text.CliTuiOffline);
            Load();
        }
        else if (connectionChanged) Notify(live ? Text.CliTuiReady : Text.CliTuiOffline);
        if (Current == Page.Backups && !state.SetUp) instructions.Text = Text.CliTuiSetupKeys;
    }

    private string Health() => status.Value is not { } state ? string.Empty :
        Format(tabs.Bounds.Width < 56 ? Text.CliTuiServiceShort : Text.CliTuiService, state.Service, state.Helper.Status);

    private Visual Details()
    {
        if (Selected is not { } item)
        {
            if (status.Value is null) return Label(Text.CliDashboardPending);
            return new Group(Text.CliTuiWelcome, Label(Text.CliTuiNeedsSetup)).HorizontalAlignment(Align.Stretch);
        }

        var lines = new List<Visual>();
        if (item.Percent is { } percent)
        {
            lines.Add(new HStack(Label(Format(Text.CliTuiPercent, percent)),
                new ProgressBar(percent / 100).Style(ProgressBarStyle.Shaded).HorizontalAlignment(Align.Stretch))
                .Spacing(1).HorizontalAlignment(Align.Stretch));
        }

        if (Root.Bounds.Height < 16) return new VStack([.. lines]);
        if (item.LastRun is { } last)
        {
            lines.Add(Label(Format(Text.CliTuiLast, Timestamp(last.FinishedAt), last.Status)));
            if (Source(last.ReadMode) is { } source && Root.Bounds.Height >= 20) lines.Add(Label("  " + source));
        }
        else lines.Add(Label(Text.CliNeverRun));
        if (item.Paused) lines.Add(Label(Text.NextBackupPaused));
        else if (item.NextRun is { } next) lines.Add(Label(Format(item.Overdue ? Text.CliBackupOverdue : Text.CliTuiNext, Timestamp(next))));
        if (item.WaitingFor.Length > 0) lines.Add(Label(Format(Text.ConditionWaitingFor, string.Join(' ', item.WaitingFor))));
        lines.Add(Label(HumanRenderer.StorageLine(item.StoredBytes, item.Estimated, item.SnapshotCount)));
        return new Group(Label(Format(Text.CliTuiCurrent, item.Name, item.Summary)), new VStack([.. lines]).Spacing(0))
            .HorizontalAlignment(Align.Stretch);
    }

    private void Key(KeyEventArgs e)
    {
        var key = char.ToLowerInvariant(e.Char ?? '\0');
        e.Handled = true;
        if (key is >= '1' and <= '6') Select((Page)(key - '1'));
        else if (key is 'q' or TerminalChar.CtrlC || e.Key == TerminalKey.Escape && Current == Page.Backups) Root.App?.Stop();
        else if (key == '?' || e.Key == TerminalKey.F1) Info(Text.CliTuiHelpTitle, Text.CliTuiTips);
        else if (e.Key == TerminalKey.F5)
        {
            refresh();
            Load();
        }
        else if (Current == Page.Snapshots && snapshot is not null && e.Key is TerminalKey.Backspace or TerminalKey.Escape) GoUp();
        else if (e.Key == TerminalKey.Escape) Select(Page.Backups);
        else if (e.Key == TerminalKey.Enter) Activate();
        else if (key == 'j' && List.Items.Count > 0) List.SelectedIndex = Math.Min(List.Items.Count - 1, List.SelectedIndex + 1);
        else if (key == 'k' && List.Items.Count > 0) List.SelectedIndex = Math.Max(0, List.SelectedIndex - 1);
        else if (key == 'l') PromptCommand([Verbs.Login]);
        else if (Current == Page.Backups && Selected is { } item && key is 'p' or 'c' or 'r') Action(item, key);
        else e.Handled = false;
    }

    private void Select(Page page)
    {
        tabs.SelectedIndex = (int)page;
        Root.App?.Focus(List);
    }

    private void Activate()
    {
        if (Current == Page.Account) Account(List.SelectedIndex);
        else if (Current == Page.Doctor)
        {
            if (At(checks, List.SelectedIndex) is { } check) Info(check.Id, check.Message);
        }
        else if (Selected is not { } item)
        {
            if (status.Value is { SetUp: false }) Setup();
            else Notify(Text.CliTuiNotSelected);
        }
        else if (Current == Page.Backups) Menu(item);
        else if (Current == Page.History)
        {
            if (At(history, List.SelectedIndex) is { } entry) Info(item.Name, string.Join(Environment.NewLine, RunLines(entry)));
        }
        else if (Current == Page.Snapshots) Browse();
        else if (Current == Page.Settings) Edit(List.SelectedIndex);
    }
}
