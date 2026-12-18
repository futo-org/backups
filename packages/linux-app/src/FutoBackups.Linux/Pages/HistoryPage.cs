using System.Windows.Input;

using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public enum RestoreToast
{
    None,
    Now,
    UnlessTheWindowComesBack,
}

public static class RestoreResult
{
    public static (string[] Icon, string CssClass) Prefix(StatusTint tint) => tint switch
    {
        StatusTint.Success => (LinuxIcons.Done, "success"),
        StatusTint.Caution => (LinuxIcons.Warning, "warning"),
        StatusTint.Critical => (LinuxIcons.Error, "error"),
        _ => (LinuxIcons.Info, "dim-label"),
    };

    public static RestoreToast Toast(bool pageVisible, bool windowVisible, bool windowActive) =>
        !windowVisible ? RestoreToast.None : !pageVisible ? RestoreToast.Now : windowActive ? RestoreToast.None : RestoreToast.UnlessTheWindowComesBack;

    public static string? ToastButton(bool canReveal) => canReveal ? Text.CommonShowInFileExplorer : null;
}

public sealed class HistoryPage : IPage
{
    public const string SnapshotSourceDropDown = "history-snapshot-source";

    private readonly record struct ActivityRowKey(RunItem Run, bool HasSupportLog, int Occurrence);

    private const string ListChild = "list";
    private const string LoadingChild = "loading";
    private const string EmptyChild = "empty";
    private const string FailedChild = "failed";
    private const string SignedOutChild = "signed-out";
    private const uint WindowReturnMs = 1000;
    private static readonly string[] TintClasses = ["success", "warning", "error", "dim-label"];

    private readonly AppServices services;
    private readonly Func<Adw.ToastOverlay> toasts;
    private readonly Bindings bindings = new();
    private readonly Adw.BreakpointBin bin;
    private readonly Gtk.Button refresh;
    private readonly Gtk.Box restoreArea;
    private readonly Gtk.Revealer resultRevealer;
    private readonly Gtk.Revealer restoringRevealer;
    private readonly Gtk.Image resultIcon;
    private readonly Gtk.ScrolledWindow scroller;
    private readonly Gtk.Viewport viewport;
    private readonly Gtk.Box days;
    private readonly Gtk.Stack snapshotsStack;
    private readonly Gtk.Box activity;
    private readonly Gtk.SearchEntry search;
    private readonly SnapshotList<SnapshotDayGroup, SnapshotRow> snapshots;
    private readonly Reconciler<ActivityRowKey, ActivityRowKey, Gtk.ListBoxRow> activityRows;
    private readonly Dictionary<Gtk.ListBoxRow, Bindings> runBindings = [];
    private Gtk.Button? revealButton;
    private Gtk.Image? revealIcon;
    private Gtk.Label? revealLabel;
    private Gtk.ProgressBar? progress;
    private Gtk.ProgressBar? narrowProgress;
    private Gtk.Button? cancel;
    private Gtk.Button? stackedCancel;
    private Gtk.ListBoxRow? narrowProgressRow;
    private bool rowsNarrow;
    private bool rowsStacked;
    private bool compact;
    private bool resultOpen;
    private Adw.Toast? restoreToast;
    private uint toastWait;
    private Bindings? toastWaitBindings;

    public HistoryPage(HistoryViewModel history, AppServices services, Func<Adw.ToastOverlay> toasts, Action actionsChanged)
    {
        History = history;
        this.services = services;
        this.toasts = toasts;

        refresh = Gtk.Button.NewFromIconName(LinuxIcons.Refresh[0]);
        refresh.SetActionName("win.refresh");
        refresh.SetTooltipText(Text.HistoryRefresh);
        A11y.Label(refresh, Text.HistoryRefresh);

        resultIcon = Gtk.Image.New();
        A11y.Hidden(resultIcon);
        resultRevealer = Revealer(BoxedList(ResultRow()));
        restoringRevealer = Revealer(RestoringList());
        restoreArea = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        restoreArea.SetMarginTop(6);
        restoreArea.Append(resultRevealer);
        restoreArea.Append(restoringRevealer);
        restoreArea.SetVisible(false);

        var retention = Gtk.Label.New(null);
        retention.AddCssClass("dim-label");
        retention.SetWrap(true);
        retention.SetXalign(0);
        retention.SetHexpand(true);
        var source = Gtk.DropDown.NewFromStrings([.. HistoryViewModel.SnapshotSourceLabels]);
        source.SetName(SnapshotSourceDropDown);
        source.SetEnableSearch(false);
        source.SetValign(Gtk.Align.Center);
        source.SetTooltipText(Text.SnapshotsSource);
        A11y.Label(source, Text.SnapshotsSource);
        var sourceLabel = Gtk.Label.New(Text.SnapshotsSource);
        sourceLabel.SetValign(Gtk.Align.Center);
        var sourcePicker = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        sourcePicker.Append(sourceLabel);
        sourcePicker.Append(source);
        var snapshotsHeader = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        snapshotsHeader.Append(retention);
        snapshotsHeader.Append(sourcePicker);

        days = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        snapshotsStack = Gtk.Stack.New();
        snapshotsStack.SetHhomogeneous(false);
        snapshotsStack.SetVhomogeneous(false);
        snapshotsStack.SetTransitionType(Gtk.StackTransitionType.None);
        snapshotsStack.AddNamed(days, ListChild);
        snapshotsStack.AddNamed(Loading(), LoadingChild);
        snapshotsStack.AddNamed(Empty(), EmptyChild);
        snapshotsStack.AddNamed(Failed(history), FailedChild);
        snapshotsStack.AddNamed(SignedOut(), SignedOutChild);

        var heading = Gtk.Label.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Heading)]);
        heading.SetText(Text.HistoryActivity);
        heading.AddCssClass("title-4");
        heading.SetXalign(0);
        heading.SetHexpand(true);
        var filter = Gtk.DropDown.NewFromStrings([.. HistoryViewModel.RunFilterLabels]);
        filter.SetEnableSearch(false);
        filter.SetTooltipText(Text.HistoryShowResults);
        A11y.Label(filter, Text.HistoryShowResults);
        search = Gtk.SearchEntry.New();
        search.SetPlaceholderText(Text.HistorySearchActivity);
        A11y.Label(search, Text.HistorySearchActivity);
        search.SetWidthChars(18);
        var header = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        header.Append(heading);
        header.Append(filter);
        header.Append(search);
        var placeholder = Gtk.Label.New(Text.HistoryNoMatchingActivity);
        placeholder.AddCssClass("dim-label");
        placeholder.SetWrap(true);
        placeholder.SetMarginTop(18);
        placeholder.SetMarginBottom(18);
        placeholder.SetMarginStart(18);
        placeholder.SetMarginEnd(18);
        var runs = Gtk.ListBox.New();
        runs.AddCssClass("boxed-list");
        runs.SetSelectionMode(Gtk.SelectionMode.None);
        runs.SetPlaceholder(placeholder);
        activityRows = Reconciler.ForListBox(runs, (ActivityRowKey entry) => entry, CreateRunRow, (_, _) => { }, fallbackFocus: () => search);
        activity = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        activity.SetMarginTop(12);
        activity.Append(header);
        activity.Append(runs);

        var main = Gtk.Box.New(Gtk.Orientation.Vertical, 24);
        main.SetMarginTop(12);
        main.SetMarginBottom(24);
        main.Append(snapshotsHeader);
        main.Append(snapshotsStack);
        main.Append(activity);
        scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        viewport = Gtk.Viewport.New(null, null);
        viewport.SetVscrollPolicy(Gtk.ScrollablePolicy.Natural);
        viewport.SetChild(Clamp(main));
        scroller.SetChild(viewport);

        var page = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        page.Append(restoreArea);
        page.Append(scroller);
        bin = Adw.BreakpointBin.New();
        bin.SetSizeRequest(360, 200);
        bin.SetChild(page);
        var rowsBreakpoint = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 800sp"));
        var narrowBreakpoint = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 520sp"));
        var stackedBreakpoint = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 340sp"));
        bin.AddBreakpoint(rowsBreakpoint);
        bin.AddBreakpoint(narrowBreakpoint);
        bin.AddBreakpoint(stackedBreakpoint);

        snapshots = new SnapshotList<SnapshotDayGroup, SnapshotRow>(
            new BoxChildren<SnapshotDayGroup>(days, group => group.Root, () => refresh),
            _ => new SnapshotDayGroup(() => refresh),
            _ => new SnapshotRow(history, rowsNarrow, rowsStacked));

        bindings.Notify(bin, "current-breakpoint", () =>
        {
            var current = bin.GetCurrentBreakpoint();
            var narrow = current == narrowBreakpoint || current == stackedBreakpoint;
            header.SetOrientation(narrow ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal);
            snapshotsHeader.SetOrientation(narrow ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal);
            SetCompact(narrow);
            SetRowsLayout(current is not null, current == stackedBreakpoint);
        });
        bindings.Text(retention, history, nameof(HistoryViewModel.RetentionLine), () => history.RetentionLine);
        bindings.Visible(sourcePicker, history, nameof(HistoryViewModel.ShowsSnapshotSource), () => history.ShowsSnapshotSource);
        bindings.Selected(source, history, nameof(HistoryViewModel.SnapshotSourceIndex), () => history.SnapshotSourceIndex, index => history.SnapshotSourceIndex = index);
        bindings.On(history, nameof(HistoryViewModel.SnapshotDays), () => snapshots.Show(history.SnapshotDays));
        bindings.On(history, [nameof(HistoryViewModel.HasSnapshots), nameof(HistoryViewModel.ShowsSnapshotsLoading), nameof(HistoryViewModel.ShowsSnapshotsEmpty), nameof(HistoryViewModel.ShowsSnapshotsFailed), nameof(HistoryViewModel.ShowsSignedOut)], ShowSnapshotsState);
        bindings.On(history, nameof(HistoryViewModel.CanRefreshSnapshots), actionsChanged);
        bindings.Selected(filter, history, nameof(HistoryViewModel.RunFilterIndex), () => history.RunFilterIndex, index => history.RunFilterIndex = index);
        bindings.On(history, nameof(HistoryViewModel.RunQuery), () =>
        {
            if (search.GetText() != history.RunQuery)
            {
                search.SetText(history.RunQuery);
            }
        });
        void SearchChanged(Gtk.SearchEntry sender, EventArgs args) => history.RunQuery = search.GetText();
        search.OnSearchChanged += SearchChanged;
        bindings.OnDispose(() => search.OnSearchChanged -= SearchChanged);
        var escape = Gtk.ShortcutController.New();
        escape.SetScope(Gtk.ShortcutScope.Local);
        escape.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        escape.AddShortcut(Gtk.Shortcut.New(Gtk.ShortcutTrigger.ParseString("Escape"), Gtk.CallbackAction.New((_, _) =>
        {
            if (search.GetText().Length == 0) return false;
            search.SetText(string.Empty);
            return true;
        })));
        search.AddController(escape);
        bindings.OnDispose(() => search.RemoveController(escape));
        bindings.On(history, nameof(HistoryViewModel.Runs), ShowRuns);
        bindings.On(history, nameof(HistoryViewModel.IsRestoring), () => Reveal(restoringRevealer, history.IsRestoring));
        bindings.On(history, nameof(HistoryViewModel.IsRestoreResultOpen), RestoreResultChanged);
        foreach (var command in new ICommand[] { history.ShowWarningsCommand, history.BrowseCommand, history.RestoreCommand })
        {
            void CanExecuteChanged(object? sender, EventArgs args) => RefreshRowSensitivity();
            command.CanExecuteChanged += CanExecuteChanged;
            bindings.OnDispose(() => command.CanExecuteChanged -= CanExecuteChanged);
        }
    }

    public HistoryViewModel History { get; }

    public string Tag => MainWindow.History;

    public string Title => Text.CommonHistory;

    public Gtk.Widget Root => bin;

    public Gtk.Widget? HeaderStart => refresh;

    public bool Compact { get; set; }

    public bool CanRefresh => History.CanRefreshSnapshots;

    public int RowsCreated => snapshots.RowsCreated;

    public int RowsChanged => snapshots.RowsChanged;

    public IReadOnlyCollection<SnapshotRow> SnapshotRows => snapshots.Rows;

    public Gtk.ScrolledWindow Scroller => scroller;

    public (int Pinned, int Snapshots) ContentWidths => (Math.Max(PinnedWidth(resultRevealer), PinnedWidth(restoringRevealer)), days.GetWidth());

    public bool SearchHasFocus => search.GetFocusChild() is { } text && text.HasFocus;

    public string RunQueryShown => search.GetText();

    public void Shown()
    {
    }

    public void Hidden()
    {
    }

    public void Refresh()
    {
        if (History.RefreshCommand.CanExecute(null))
        {
            History.RefreshCommand.Execute(null);
        }
    }

    public void Find()
    {
        search.GrabFocus();
        if (!activity.ComputeBounds(viewport.GetChild()!, out var bounds)) return;
        var adjustment = scroller.GetVadjustment();
        adjustment.SetValue(Math.Min(bounds.GetY(), adjustment.GetUpper() - adjustment.GetPageSize()));
    }

    public void Dispose()
    {
        CancelToastWait();
        bindings.Dispose();
        foreach (var binding in runBindings.Values)
        {
            binding.Dispose();
        }

        foreach (var row in snapshots.Rows)
        {
            row.Dispose();
        }

        History.Dispose();
    }

    private static Adw.Clamp Clamp(Gtk.Widget child)
    {
        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(840);
        clamp.SetTighteningThreshold(Cards.TighteningThreshold);
        clamp.SetUnit(Adw.LengthUnit.Sp);
        clamp.SetMarginStart(12);
        clamp.SetMarginEnd(12);
        clamp.SetChild(child);
        return clamp;
    }

    private static int PinnedWidth(Gtk.Revealer revealer) => (revealer.GetChild() as Adw.Clamp)?.GetChild()?.GetWidth() ?? 0;

    private static Gtk.Widget Loading()
    {
        var spinner = Spinners.Create(32, Text.HistoryLoadingSnapshots);
        spinner.SetHalign(Gtk.Align.Center);
        spinner.SetValign(Gtk.Align.Center);
        spinner.SetMarginTop(48);
        spinner.SetMarginBottom(48);
        return spinner;
    }

    private static Adw.StatusPage Empty()
    {
        var empty = Adw.StatusPage.New();
        empty.AddCssClass("compact");
        empty.SetIconName(LinuxIcons.SnapshotsTile[0]);
        empty.SetTitle(Text.HistoryNoSnapshots);
        empty.SetDescription(Markup.Plain(Text.HistoryNoSnapshotsHint));
        return empty;
    }

    private Adw.StatusPage Failed(HistoryViewModel history)
    {
        var error = Gtk.Label.New(null);
        error.AddCssClass("dim-label");
        error.SetWrap(true);
        error.SetWrapMode(Pango.WrapMode.WordChar);
        error.SetSelectable(true);
        error.SetJustify(Gtk.Justification.Center);
        error.SetMaxWidthChars(50);
        bindings.Text(error, history, nameof(HistoryViewModel.SnapshotsError), () => history.SnapshotsError);
        var tryAgain = Gtk.Button.NewWithLabel(Text.CommonTryAgain);
        tryAgain.AddCssClass("pill");
        tryAgain.SetHalign(Gtk.Align.Center);
        bindings.Command(tryAgain, history.RefreshCommand);
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        box.Append(error);
        box.Append(tryAgain);
        var failed = Adw.StatusPage.New();
        failed.AddCssClass("compact");
        failed.SetIconName(LinuxIcons.Warning[0]);
        failed.SetTitle(Text.HistoryCouldNotLoad);
        failed.SetChild(box);
        return failed;
    }

    private Adw.StatusPage SignedOut()
    {
        var signIn = Gtk.Button.NewWithLabel(Text.CommonSignIn);
        signIn.AddCssClass("pill");
        signIn.AddCssClass("suggested-action");
        signIn.SetHalign(Gtk.Align.Center);
        bindings.Command(signIn, services.Status.SignInCommand);
        var signedOut = Adw.StatusPage.New();
        signedOut.AddCssClass("compact");
        signedOut.SetIconName(LinuxIcons.StatusNames(StatusIcon.Person)[0]);
        signedOut.SetTitle(Text.StatusSignedOut);
        signedOut.SetDescription(Markup.Plain(Text.StatusSignedOutSubtitle));
        signedOut.SetChild(signIn);
        return signedOut;
    }

    private static Gtk.ListBox BoxedList(params Gtk.ListBoxRow[] rows)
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

    private Gtk.Revealer Revealer(Gtk.ListBox list)
    {
        var clamp = Clamp(list);
        clamp.SetMarginTop(6);
        clamp.SetMarginBottom(6);
        var revealer = Gtk.Revealer.New();
        revealer.SetTransitionType(Gtk.RevealerTransitionType.SlideDown);
        revealer.SetChild(clamp);
        revealer.SetVisible(false);
        bindings.Notify(revealer, "child-revealed", () => ShowRevealer(revealer));
        return revealer;
    }

    private void Reveal(Gtk.Revealer revealer, bool reveal)
    {
        revealer.SetRevealChild(reveal);
        ShowRevealer(revealer);
    }

    private void ShowRevealer(Gtk.Revealer revealer)
    {
        revealer.SetVisible(revealer.GetRevealChild() || revealer.GetChildRevealed());
        restoreArea.SetVisible(resultRevealer.GetVisible() || restoringRevealer.GetVisible());
    }

    private Adw.ActionRow ResultRow()
    {
        var history = History;
        var row = Rows.Action(string.Empty);
        row.SetSubtitleSelectable(true);
        resultIcon.SetValign(Gtk.Align.Center);
        row.AddPrefix(resultIcon);
        var icon = revealIcon = LinuxIcons.Image(LinuxIcons.OpenFolder);
        icon.SetVisible(false);
        A11y.Hidden(icon);
        var label = revealLabel = Gtk.Label.New(Text.CommonShowInFileExplorer);
        var content = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        content.Append(icon);
        content.Append(label);
        var reveal = revealButton = Gtk.Button.New();
        reveal.SetChild(content);
        reveal.SetValign(Gtk.Align.Center);
        A11y.Label(reveal, Text.CommonShowInFileExplorer);
        bindings.Command(reveal, history.RevealRestoredCommand);
        bindings.Visible(reveal, history, nameof(HistoryViewModel.CanRevealRestored), () => history.CanRevealRestored);
        var close = Gtk.Button.NewFromIconName(LinuxIcons.Dismiss[0]);
        close.AddCssClass("flat");
        close.AddCssClass("circular");
        close.SetValign(Gtk.Align.Center);
        close.SetTooltipText(Text.CommonClose);
        A11y.Label(close, Text.CommonClose);
        bindings.Clicked(close, () => history.IsRestoreResultOpen = false);
        row.AddSuffix(reveal);
        row.AddSuffix(close);
        bindings.On(history, nameof(HistoryViewModel.RestoreResultTitle), () => row.SetTitle(history.RestoreResultTitle));
        bindings.On(history, nameof(HistoryViewModel.RestoreResultMessage), () => row.SetSubtitle(history.RestoreResultMessage));
        bindings.On(history, nameof(HistoryViewModel.RestoreResultTint), () =>
        {
            var (icon, cssClass) = RestoreResult.Prefix(history.RestoreResultTint);
            resultIcon.SetFromGicon(LinuxIcons.Themed(icon));
            foreach (var tint in TintClasses)
            {
                resultIcon.RemoveCssClass(tint);
            }

            resultIcon.AddCssClass(cssClass);
        });
        return row;
    }

    private Gtk.ListBox RestoringList()
    {
        var status = services.Status;
        var row = Rows.Action(string.Empty);
        row.SetSubtitleLines(2);
        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        row.AddPrefix(spinner);
        var progress = this.progress = Gtk.ProgressBar.New();
        progress.SetSizeRequest(120, -1);
        progress.SetValign(Gtk.Align.Center);
        A11y.Label(progress, Text.OverviewProgress);
        var cancel = this.cancel = Gtk.Button.New();
        cancel.SetValign(Gtk.Align.Center);
        bindings.Command(cancel, status.CancelCommand);
        row.AddSuffix(progress);
        row.AddSuffix(cancel);
        var narrowProgress = this.narrowProgress = Gtk.ProgressBar.New();
        narrowProgress.SetHexpand(true);
        A11y.Label(narrowProgress, Text.OverviewProgress);
        var stackedCancel = this.stackedCancel = Gtk.Button.New();
        stackedCancel.SetHalign(Gtk.Align.End);
        bindings.Command(stackedCancel, status.CancelCommand);
        var below = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        below.SetMarginStart(12);
        below.SetMarginEnd(12);
        below.SetMarginBottom(12);
        below.Append(narrowProgress);
        below.Append(stackedCancel);
        var progressRow = narrowProgressRow = Gtk.ListBoxRow.New();
        progressRow.SetActivatable(false);
        progressRow.SetSelectable(false);
        progressRow.SetFocusable(false);
        progressRow.SetChild(below);
        row.AddCssClass("restoring");
        bindings.On(status, nameof(StatusViewModel.StatusTitle), () => row.SetTitle(status.StatusTitle));
        bindings.On(status, nameof(StatusViewModel.StatusSubtitle), () => row.SetSubtitle(status.StatusSubtitle));
        bindings.On(status, nameof(StatusViewModel.HasProgress), ShowProgress);
        bindings.On(status, nameof(StatusViewModel.ProgressPercent), () =>
        {
            progress.SetFraction(status.ProgressPercent / 100);
            narrowProgress.SetFraction(status.ProgressPercent / 100);
        });
        bindings.On(status, nameof(StatusViewModel.CancelActionLabel), () =>
        {
            cancel.SetLabel(status.CancelActionLabel);
            stackedCancel.SetLabel(status.CancelActionLabel);
        });
        return BoxedList(row, progressRow);
    }

    private void ShowSnapshotsState()
    {
        var history = History;
        snapshotsStack.SetVisibleChildName(history.HasSnapshots ? ListChild : history.ShowsSignedOut ? SignedOutChild : history.ShowsSnapshotsLoading ? LoadingChild : history.ShowsSnapshotsEmpty ? EmptyChild : FailedChild);
    }

    private void SetCompact(bool narrow)
    {
        if (compact == narrow) return;
        compact = narrow;
        ShowProgress();
        if (revealButton is not { } reveal) return;
        revealIcon?.SetVisible(narrow);
        revealLabel?.SetVisible(!narrow);
        reveal.SetTooltipText(narrow ? Text.CommonShowInFileExplorer : null);
        if (narrow)
        {
            reveal.AddCssClass("image-button");
        }
        else
        {
            reveal.RemoveCssClass("image-button");
        }
    }

    private void ShowProgress()
    {
        var has = services.Status.HasProgress;
        progress?.SetVisible(has && !compact);
        narrowProgress?.SetVisible(has);
        cancel?.SetVisible(!rowsStacked);
        stackedCancel?.SetVisible(rowsStacked);
        narrowProgressRow?.SetVisible((has && compact) || rowsStacked);
    }

    private void SetRowsLayout(bool narrow, bool stacked)
    {
        if (rowsNarrow == narrow && rowsStacked == stacked) return;
        rowsNarrow = narrow;
        rowsStacked = stacked;
        ShowProgress();
        foreach (var row in snapshots.Rows)
        {
            row.SetLayout(narrow, stacked);
        }
    }

    private void RefreshRowSensitivity()
    {
        foreach (var row in snapshots.Rows)
        {
            row.RefreshSensitivity();
        }
    }

    private Gtk.ListBoxRow CreateRunRow(ActivityRowKey entry)
    {
        var binding = new Bindings();
        var row = RunRow.Create(entry.Run, History, binding);
        runBindings.Add(row, binding);
        return row;
    }

    private void ShowRuns()
    {
        var occurrences = new Dictionary<RunItem, int>();
        var entries = new List<ActivityRowKey>();
        foreach (var run in History.Runs)
        {
            var occurrence = occurrences.GetValueOrDefault(run);
            occurrences[run] = occurrence + 1;
            entries.Add(new ActivityRowKey(run, run.HasSupportLog, occurrence));
        }

        activityRows.Reconcile(entries);
        foreach (var removed in runBindings.Keys.Where(row => row.GetParent() is null).ToList())
        {
            runBindings[removed].Dispose();
            runBindings.Remove(removed);
        }
    }

    private void RestoreResultChanged()
    {
        var open = History.IsRestoreResultOpen;
        Reveal(resultRevealer, open);
        var opened = open && !resultOpen;
        resultOpen = open;
        if (!open)
        {
            CancelToastWait();
            var shown = restoreToast;
            restoreToast = null;
            shown?.Dismiss();
        }

        if (!opened) return;
        A11y.Announce(toasts(), History.RestoreResultTitle, Gtk.AccessibleAnnouncementPriority.Medium);
        if (services.Host.Window is not { } window) return;
        switch (RestoreResult.Toast(bin.GetMapped(), window.GetVisible(), window.GetIsActive()))
        {
            case RestoreToast.Now:
                ShowRestoreToast();
                break;
            case RestoreToast.UnlessTheWindowComesBack:
                ToastUnlessTheWindowComesBack(window);
                break;
        }
    }

    private void ToastUnlessTheWindowComesBack(Gtk.Window window)
    {
        CancelToastWait();
        var waiting = toastWaitBindings = new Bindings();
        waiting.Notify(window, "is-active", () =>
        {
            if (window.GetIsActive())
            {
                CancelToastWait();
            }
        });
        toastWait = GLib.Functions.TimeoutAdd(GLib.Constants.PRIORITY_DEFAULT, WindowReturnMs, Guard.Source(() =>
        {
            toastWait = 0;
            CancelToastWait();
            if (History.IsRestoreResultOpen && window.GetVisible() && !window.GetIsActive())
            {
                ShowRestoreToast();
            }

            return false;
        }));
    }

    private void CancelToastWait()
    {
        if (toastWait != 0)
        {
            GLib.Functions.SourceRemove(toastWait);
            toastWait = 0;
        }

        toastWaitBindings?.Dispose();
        toastWaitBindings = null;
    }

    private void ShowRestoreToast()
    {
        var overlay = toasts();
        var toast = Adw.Toast.New(History.RestoreResultTitle);
        toast.SetUseMarkup(false);
        toast.SetPriority(Adw.ToastPriority.High);
        toast.SetTimeout(10);
        var toastBindings = new Bindings();
        if (RestoreResult.ToastButton(History.CanRevealRestored) is { } label && services.Model.RestoredFolders is [var folder, ..])
        {
            toast.SetButtonLabel(label);
            void ShowFolder(Adw.Toast sender, EventArgs args) => _ = Guard.Task(services.FileReveal.RevealAsync(folder));
            toast.OnButtonClicked += ShowFolder;
            toastBindings.OnDispose(() => toast.OnButtonClicked -= ShowFolder);
        }

        void Dismissed(Adw.Toast sender, EventArgs args)
        {
            toastBindings.Dispose();
            if (restoreToast == toast)
            {
                restoreToast = null;
            }
        }

        toast.OnDismissed += Dismissed;
        toastBindings.OnDispose(() => toast.OnDismissed -= Dismissed);
        bindings.Add(toastBindings);
        restoreToast = toast;
        overlay.AddToast(toast);
    }
}
