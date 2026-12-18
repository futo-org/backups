using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public sealed class OverviewPage : IPage
{
    public const string CronRowName = "cron";
    public const string TimeButtonName = "schedule-time";
    public const int RingDiameter = 112;
    public const int ScheduleMinuteStep = 5;
    public const string DashboardClass = "dashboard";
    public const uint FlowBoxNaturalWidthFix = 18;

    private readonly AppServices services;
    private readonly StatusViewModel status;
    private readonly Bindings bindings = new();
    private readonly Adw.BreakpointBin bin;
    private readonly StatusRing ring;
    private readonly UploadSpeedChart chart;
    private readonly TimeEntry time;
    private readonly Gtk.Box statusInner;
    private readonly Gtk.Box attention;
    private readonly Gtk.Box statusActions;
    private readonly Gtk.Box speedInner;
    private readonly Gtk.Box speedLeft;
    private readonly Gtk.Box tiles;
    private readonly List<Gtk.Label> statusLabels = [];

    public OverviewPage(OverviewViewModel viewModel, AppServices services)
    {
        ViewModel = viewModel;
        this.services = services;
        status = services.Status;
        bin = Adw.BreakpointBin.New();
        ring = new StatusRing(status, RingDiameter);
        chart = new UploadSpeedChart(status);
        time = new TimeEntry(Text.OverviewTime, ScheduleMinuteStep, () => ViewModel.ScheduleTime, value => ViewModel.ScheduleTime = value, ViewModel, nameof(OverviewViewModel.ScheduleTime));
        time.Root.SetName(TimeButtonName);
        statusInner = Gtk.Box.New(Gtk.Orientation.Horizontal, 24);
        attention = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        statusActions = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        speedInner = Gtk.Box.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Group)]);
        speedLeft = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
        tiles = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);

        var column = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        column.AddCssClass(DashboardClass);
        column.SetMarginBottom(24);
        column.SetMarginStart(12);
        column.SetMarginEnd(12);
        column.Append(MissingOnService());
        column.Append(MissingKey());
        column.Append(OtherDestinationOffer());
        column.Append(StatusCard());
        column.Append(SpeedCard());
        column.Append(Tiles());
        column.Append(Schedule());
        column.Append(FailureNotificationPrompt());

        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(840);
        clamp.SetTighteningThreshold(Cards.TighteningThreshold);
        clamp.SetUnit(Adw.LengthUnit.Sp);
        clamp.SetChild(column);
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(clamp);

        bin.SetSizeRequest(360, 200);
        bin.SetChild(scroller);
        var narrow = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 560sp"));
        narrow.AddSetter(statusInner, "orientation", Enum("GtkOrientation", (int)Gtk.Orientation.Vertical));
        narrow.AddSetter(ring.Root, "halign", Enum("GtkAlign", (int)Gtk.Align.Center));
        foreach (var label in statusLabels)
        {
            narrow.AddSetter(label, "xalign", new GObject.Value(0.5f));
            narrow.AddSetter(label, "justify", Enum("GtkJustification", (int)Gtk.Justification.Center));
        }

        narrow.AddSetter(attention, "halign", Enum("GtkAlign", (int)Gtk.Align.Center));
        narrow.AddSetter(statusActions, "halign", Enum("GtkAlign", (int)Gtk.Align.Center));
        narrow.AddSetter(statusActions, "orientation", Enum("GtkOrientation", (int)Gtk.Orientation.Vertical));
        narrow.AddSetter(speedInner, "orientation", Enum("GtkOrientation", (int)Gtk.Orientation.Vertical));
        narrow.AddSetter(speedLeft, "width-request", new GObject.Value(-1));
        narrow.AddSetter(tiles, "orientation", Enum("GtkOrientation", (int)Gtk.Orientation.Vertical));
        bin.AddBreakpoint(narrow);
    }

    public OverviewViewModel ViewModel { get; }

    public string Tag => MainWindow.Overview;

    public string Title => Text.CommonOverview;

    public Gtk.Widget Root => bin;

    public Gtk.Widget? HeaderStart => null;

    public bool Compact { get; set; }

    public void Shown()
    {
    }

    public void Hidden()
    {
    }

    public void Dispose()
    {
        bindings.Dispose();
        ring.Dispose();
        chart.Dispose();
        time.Dispose();
        ViewModel.Dispose();
    }

    private static GObject.Value Enum(string type, int value)
    {
        var result = new GObject.Value(GObject.Functions.TypeFromName(type));
        result.SetEnum(value);
        return result;
    }

    private static Gtk.ListBox Notice(Adw.ActionRow row)
    {
        row.SetActivatable(false);
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.Append(row);
        return list;
    }

    private static Gtk.Image Decoration(string[] icon, string? cssClass, int size = 0)
    {
        var image = LinuxIcons.Image(icon, size);
        if (cssClass is not null)
        {
            image.AddCssClass(cssClass);
        }

        A11y.Hidden(image);
        return image;
    }

    private static (Gtk.Button Button, Adw.ButtonContent Content) ContentButton(string icon, string label)
    {
        var content = Adw.ButtonContent.New();
        content.SetIconName(icon);
        content.SetLabel(label);
        content.SetCanShrink(true);
        var button = Gtk.Button.New();
        button.SetChild(content);
        A11y.Label(button, label);
        return (button, content);
    }

    private Gtk.ListBox MissingOnService()
    {
        var row = Rows.Action(Text.OverviewMissingOnServiceTitle, Text.OverviewMissingOnServiceMessage);
        row.AddPrefix(Decoration(LinuxIcons.Error, "error", 16));
        var start = Gtk.Button.NewWithLabel(Text.OverviewStartNewBackup);
        start.AddCssClass("suggested-action");
        start.SetValign(Gtk.Align.Center);
        bindings.Command(start, ViewModel.StartReplacementCommand);
        row.AddSuffix(start);
        var list = Notice(row);
        bindings.Visible(list, ViewModel, nameof(OverviewViewModel.IsMissingOnService), () => ViewModel.IsMissingOnService);
        return list;
    }

    private Gtk.ListBox MissingKey()
    {
        var row = Rows.Action(Text.KeyMissingTitle, Text.KeyMissingSubtitle);
        row.AddPrefix(Decoration(LinuxIcons.StatusNames(StatusIcon.Key), "warning"));
        var enter = Gtk.Button.NewWithLabel(Text.KeyEnterRecoveryKey);
        enter.SetValign(Gtk.Align.Center);
        bindings.Command(enter, status.EnterRecoveryKeyCommand);
        row.AddSuffix(enter);
        var list = Notice(row);
        bindings.Visible(list, ViewModel, nameof(OverviewViewModel.IsMissingRecoveryKey), () => ViewModel.IsMissingRecoveryKey);
        return list;
    }

    private Gtk.Box OtherDestinationOffer()
    {
        var title = Gtk.Label.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Heading)]);
        title.AddCssClass("heading");
        title.SetWrap(true);
        title.SetXalign(0);
        title.SetHexpand(true);
        var heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        heading.Append(Decoration(LinuxIcons.Info, null));
        heading.Append(title);

        var body = Gtk.Label.New(null);
        body.SetWrap(true);
        body.SetXalign(0);
        var later = Gtk.Label.New(Text.OfferLater);
        later.AddCssClass("caption");
        later.AddCssClass("dim-label");
        later.SetWrap(true);
        later.SetXalign(0);

        var setUp = FlowButton(Gtk.Button.New());
        setUp.AddCssClass("suggested-action");
        bindings.Command(setUp, ViewModel.SetUpOtherDestinationCommand);
        var notNow = FlowButton(Gtk.Button.NewWithLabel(Text.CommonNotNow));
        bindings.Command(notNow, ViewModel.DismissOtherDestinationCommand);
        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        buttons.Append(setUp);
        buttons.Append(notNow);

        var card = Gtk.Box.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Group)]);
        card.SetOrientation(Gtk.Orientation.Vertical);
        card.SetSpacing(8);
        card.AddCssClass("card");
        var inner = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
        inner.SetMarginTop(16);
        inner.SetMarginBottom(16);
        inner.SetMarginStart(16);
        inner.SetMarginEnd(16);
        inner.Append(heading);
        inner.Append(body);
        inner.Append(later);
        inner.Append(buttons);
        card.Append(inner);

        bindings.On(ViewModel, [nameof(OverviewViewModel.OtherDestinationTitle), nameof(OverviewViewModel.OtherDestinationBody), nameof(OverviewViewModel.OtherDestinationAction)], () =>
        {
            title.SetText(ViewModel.OtherDestinationTitle);
            body.SetText(ViewModel.OtherDestinationBody);
            setUp.SetLabel(ViewModel.OtherDestinationAction);
            A11y.Label(card, ViewModel.OtherDestinationTitle);
        });
        bindings.Visible(card, ViewModel, nameof(OverviewViewModel.OffersOtherDestination), () => ViewModel.OffersOtherDestination);
        return card;
    }

    private static Gtk.Button FlowButton(Gtk.Button button)
    {
        button.SetHalign(Gtk.Align.Start);
        if (button.GetChild() is Gtk.Label label)
        {
            label.SetWrap(true);
            label.SetJustify(Gtk.Justification.Center);
        }

        return button;
    }

    private Gtk.Box StatusCard()
    {
        var title = StatusLabel();
        title.AddCssClass("title-2");
        title.SetWrapMode(Pango.WrapMode.WordChar);
        bindings.Text(title, status, nameof(StatusViewModel.StatusTitle), () => status.StatusTitle);

        var subtitle = StatusLabel();
        subtitle.AddCssClass("dim-label");
        subtitle.SetSelectable(true);
        bindings.On(status, nameof(StatusViewModel.StatusSubtitle), () =>
        {
            subtitle.SetText(status.StatusSubtitle);
            subtitle.SetVisible(status.StatusSubtitle.Length > 0);
        });

        SelectAllOnlyUnderKeyboardFocus(subtitle);

        var absoluteTime = StatusLabel();
        absoluteTime.AddCssClass("caption");
        absoluteTime.AddCssClass("dim-label");
        bindings.On(status, nameof(StatusViewModel.LastBackupTooltip), () =>
        {
            var absolute = status.LastBackupTooltip ?? string.Empty;
            absoluteTime.SetText(absolute);
            absoluteTime.SetVisible(absolute.Length > 0);
            subtitle.SetTooltipText(status.LastBackupTooltip);
            A11y.Description(subtitle, absolute);
        });

        var result = StatusLabel();
        result.AddCssClass("caption");
        result.AddCssClass("dim-label");
        bindings.Text(result, ViewModel, nameof(OverviewViewModel.LastResultDetail), () => ViewModel.LastResultDetail);
        bindings.Visible(result, ViewModel, nameof(OverviewViewModel.HasLastResultDetail), () => ViewModel.HasLastResultDetail);

        var destinationProgress = StatusLabel();
        destinationProgress.AddCssClass("caption");
        destinationProgress.AddCssClass("dim-label");
        bindings.Text(destinationProgress, status, nameof(StatusViewModel.DestinationProgressText), () => status.DestinationProgressText);
        bindings.Visible(destinationProgress, status, nameof(StatusViewModel.HasDestinationProgress), () => status.HasDestinationProgress);

        var destinationResults = StatusLabel();
        destinationResults.AddCssClass("caption");
        destinationResults.AddCssClass("dim-label");
        bindings.Text(destinationResults, status, nameof(StatusViewModel.DestinationResultsText), () => status.DestinationResultsText);
        bindings.Visible(destinationResults, status, nameof(StatusViewModel.HasDestinationResults), () => status.HasDestinationResults);

        var busyHint = StatusLabel(Text.OverviewContinuesInBackground);
        busyHint.AddCssClass("caption");
        busyHint.AddCssClass("dim-label");
        bindings.Visible(busyHint, status, nameof(StatusViewModel.IsBusy), () => status.IsBusy);

        statusActions.SetMarginTop(14);
        statusActions.SetHalign(Gtk.Align.Start);
        statusActions.Append(BackUpButton());
        statusActions.Append(ActionButton(LinuxIcons.Add[0], Text.OverviewAddFolders, nameof(StatusViewModel.ShowsAddFoldersAction), () => status.ShowsAddFoldersAction, status.AddFoldersCommand));
        statusActions.Append(TextButton(Text.CommonSignIn, nameof(StatusViewModel.ShowsSignInAction), () => status.ShowsSignInAction, status.SignInCommand, suggested: true));
        statusActions.Append(TextButton(Text.KeyEnterRecoveryKey, nameof(StatusViewModel.ShowsRecoveryKeyAction), () => status.ShowsRecoveryKeyAction, status.EnterRecoveryKeyCommand, suggested: true));
        statusActions.Append(CancelButton());
        statusActions.Append(WarningsButton());
        for (var action = statusActions.GetFirstChild(); action is not null; action = action.GetNextSibling())
        {
            bindings.Notify(action, "visible", ShowStatusActionsWhenAnyIs);
        }

        ShowStatusActionsWhenAnyIs();

        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
        text.SetValign(Gtk.Align.Center);
        text.SetHexpand(true);
        text.Append(AttentionCaption());
        text.Append(title);
        text.Append(subtitle);
        text.Append(absoluteTime);
        text.Append(result);
        text.Append(destinationProgress);
        text.Append(destinationResults);
        text.Append(busyHint);
        text.Append(statusActions);

        ring.Root.SetValign(Gtk.Align.Center);
        statusInner.SetMarginTop(24);
        statusInner.SetMarginBottom(24);
        statusInner.SetMarginStart(24);
        statusInner.SetMarginEnd(24);
        statusInner.Append(ring.Root);
        statusInner.Append(text);
        var card = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        card.AddCssClass("card");
        card.Append(statusInner);
        return card;
    }

    private Gtk.Box AttentionCaption()
    {
        var label = StatusLabel(Text.StatusNeedsAttention);
        label.AddCssClass("caption-heading");
        attention.SetHalign(Gtk.Align.Start);
        attention.Append(Decoration(LinuxIcons.NeedsAttention, "warning", 16));
        attention.Append(label);
        bindings.Visible(attention, status, nameof(StatusViewModel.NeedsAttention), () => AttentionMark.Of(status).Shown);
        return attention;
    }

    private void ShowStatusActionsWhenAnyIs()
    {
        var any = false;
        for (var action = statusActions.GetFirstChild(); action is not null; action = action.GetNextSibling())
        {
            any |= action.GetVisible();
        }

        statusActions.SetVisible(any);
    }

    private Gtk.Label StatusLabel(string? text = null)
    {
        var label = Gtk.Label.New(text);
        label.SetWrap(true);
        label.SetXalign(0);
        statusLabels.Add(label);
        return label;
    }

    private void SelectAllOnlyUnderKeyboardFocus(Gtk.Label label) =>
        bindings.Signal<Gtk.Widget, Gtk.Widget.StateFlagsChangedSignalArgs>(handler => label.OnStateFlagsChanged += handler, handler => label.OnStateFlagsChanged -= handler, (_, args) =>
        {
            var now = label.GetStateFlags();
            var focused = now.HasFlag(Gtk.StateFlags.Focused);
            var keyboard = now.HasFlag(Gtk.StateFlags.FocusVisible);
            var gainedFocus = focused && !args.Flags.HasFlag(Gtk.StateFlags.Focused);
            var gainedKeyboardFocus = focused && keyboard && !args.Flags.HasFlag(Gtk.StateFlags.FocusVisible);
            if (!(gainedFocus && !keyboard) && !gainedKeyboardFocus) return;
            GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
            {
                var selected = label.GetSelectionBounds(out var start, out var end) && start != end;
                if (gainedKeyboardFocus && !selected)
                {
                    label.SelectRegion(0, -1);
                }
                else if (!gainedKeyboardFocus && selected && start == 0 && end == label.GetText().Length)
                {
                    label.SelectRegion(0, 0);
                }

                return false;
            }));
        });

    private Gtk.Button BackUpButton()
    {
        var (button, content) = ContentButton(LinuxIcons.StatusNames(StatusIcon.Upload)[0], status.BackUpActionLabel);
        button.AddCssClass("suggested-action");
        bindings.On(status, nameof(StatusViewModel.BackUpActionLabel), () =>
        {
            content.SetLabel(status.BackUpActionLabel);
            A11y.Label(button, status.BackUpActionLabel);
        });
        bindings.Visible(button, status, nameof(StatusViewModel.ShowsBackUpAction), () => status.ShowsBackUpAction);
        bindings.Command(button, status.BackUpNowCommand);
        return button;
    }

    private Gtk.Button ActionButton(string icon, string label, string visibleProperty, Func<bool> visible, System.Windows.Input.ICommand command)
    {
        var (button, _) = ContentButton(icon, label);
        button.AddCssClass("suggested-action");
        bindings.Visible(button, status, visibleProperty, visible);
        bindings.Command(button, command);
        return button;
    }

    private Gtk.Button TextButton(string label, string visibleProperty, Func<bool> visible, System.Windows.Input.ICommand command, bool suggested)
    {
        var button = Gtk.Button.NewWithLabel(label);
        if (suggested)
        {
            button.AddCssClass("suggested-action");
        }

        bindings.Visible(button, status, visibleProperty, visible);
        bindings.Command(button, command);
        return button;
    }

    private Gtk.Button CancelButton()
    {
        var button = Gtk.Button.New();
        bindings.On(status, nameof(StatusViewModel.CancelActionLabel), () => button.SetLabel(status.CancelActionLabel));
        bindings.Visible(button, status, nameof(StatusViewModel.ShowsCancelAction), () => status.ShowsCancelAction);
        bindings.Command(button, status.CancelCommand);
        return button;
    }

    private Gtk.Button WarningsButton()
    {
        var (button, _) = ContentButton(LinuxIcons.Warning[0], Text.OverviewShowWarnings);
        button.AddCssClass("warning");
        bindings.Visible(button, ViewModel, nameof(OverviewViewModel.HasWarnings), () => ViewModel.HasWarnings);
        bindings.Command(button, ViewModel.ShowWarningsCommand);
        return button;
    }

    private Gtk.Box SpeedCard()
    {
        var heading = Gtk.Label.New(Text.OverviewUploadSpeedHeading);
        heading.AddCssClass("caption-heading");
        heading.AddCssClass("dim-label");
        heading.SetXalign(0);
        var rate = Gtk.Label.New(null);
        rate.AddCssClass("title-1");
        rate.AddCssClass("numeric");
        rate.SetXalign(0);
        bindings.Text(rate, status, nameof(StatusViewModel.UploadRate), () => status.UploadRate);
        var details = Gtk.Label.New(null);
        details.AddCssClass("caption");
        details.AddCssClass("dim-label");
        details.AddCssClass("numeric");
        details.SetWrap(true);
        details.SetXalign(0);
        bindings.Text(details, status, nameof(StatusViewModel.UploadDetails), () => status.UploadDetails);
        var started = Gtk.Box.New(Gtk.Orientation.Vertical, 4);
        started.Append(rate);
        started.Append(details);
        bindings.Visible(started, status, nameof(StatusViewModel.HasUploadStarted), () => status.HasUploadStarted);
        var preparing = Gtk.Label.New(Text.StatusPreparingUpload);
        preparing.AddCssClass("dim-label");
        preparing.SetXalign(0);
        preparing.SetWrap(true);
        bindings.Visible(preparing, status, nameof(StatusViewModel.HasNoUploadYet), () => status.HasNoUploadYet);

        speedLeft.SetValign(Gtk.Align.Center);
        speedLeft.SetSizeRequest(180, -1);
        speedLeft.Append(heading);
        speedLeft.Append(started);
        speedLeft.Append(preparing);

        speedInner.SetOrientation(Gtk.Orientation.Horizontal);
        speedInner.SetSpacing(20);
        speedInner.SetMarginTop(16);
        speedInner.SetMarginBottom(16);
        speedInner.SetMarginStart(16);
        speedInner.SetMarginEnd(16);
        speedInner.Append(speedLeft);
        speedInner.Append(chart.Root);
        bindings.On(status, nameof(StatusViewModel.UploadSummary), () => A11y.Label(speedInner, status.UploadSummary));

        var card = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        card.AddCssClass("card");
        card.Append(speedInner);
        bindings.Visible(card, status, nameof(StatusViewModel.IsUploading), () => status.IsUploading);
        return card;
    }

    private Gtk.Box Tiles()
    {
        tiles.SetHomogeneous(true);
        var (next, nextValue) = Tile(LinuxIcons.NextBackupTile, Text.OverviewNextBackup);
        bindings.Text(nextValue, status, nameof(StatusViewModel.NextBackup), () => status.NextBackup);
        bindings.Tooltip(nextValue, ViewModel, nameof(OverviewViewModel.NextBackupTooltip), () => ViewModel.NextBackupTooltip);
        var (protectedTile, protectedValue) = Tile(LinuxIcons.ProtectedTile, Text.OverviewProtected);
        bindings.Text(protectedValue, ViewModel, nameof(OverviewViewModel.ProtectedText), () => ViewModel.ProtectedText);
        var (snapshots, snapshotsValue) = Tile(LinuxIcons.SnapshotsTile, Text.OverviewSnapshots);
        snapshotsValue.AddCssClass("numeric");
        bindings.Text(snapshotsValue, ViewModel, nameof(OverviewViewModel.SnapshotCountText), () => ViewModel.SnapshotCountText);
        tiles.Append(next);
        tiles.Append(protectedTile);
        tiles.Append(snapshots);
        return tiles;
    }

    private static (Gtk.Box Tile, Gtk.Label Value) Tile(string[] icon, string caption)
    {
        var captionLabel = Gtk.Label.New(caption);
        captionLabel.AddCssClass("caption-heading");
        captionLabel.AddCssClass("dim-label");
        captionLabel.SetXalign(0);
        var value = Gtk.Label.New(null);
        value.AddCssClass("title-4");
        value.SetXalign(0);
        value.SetEllipsize(Pango.EllipsizeMode.End);
        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        text.SetHexpand(true);
        text.Append(captionLabel);
        text.Append(value);
        var inner = Gtk.Box.New(Gtk.Orientation.Horizontal, 14);
        inner.SetMarginTop(16);
        inner.SetMarginBottom(16);
        inner.SetMarginStart(16);
        inner.SetMarginEnd(16);
        inner.Append(Decoration(icon, "accent", 24));
        inner.Append(text);
        var tile = Gtk.Box.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Group)]);
        tile.SetOrientation(Gtk.Orientation.Vertical);
        tile.AddCssClass("card");
        A11y.Label(tile, caption);
        tile.Append(inner);
        return (tile, value);
    }

    private Gtk.ListBox Schedule()
    {
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.Append(ScheduleRow());
        list.Append(WeekdayRow());
        list.Append(TimeRow());
        var (cronRow, cronMessage) = CronRows();
        list.Append(cronRow);
        list.Append(cronMessage);
        list.Append(FoldersRow());
        return list;
    }

    private Adw.ActionRow ScheduleRow()
    {
        var row = Rows.Action(Text.CommonSchedule);
        row.SetActivatable(false);
        bindings.On(ViewModel, [nameof(OverviewViewModel.ScheduleDescription), nameof(OverviewViewModel.UpcomingRuns), nameof(OverviewViewModel.HasUpcomingRuns)], () =>
            row.SetSubtitle(ViewModel.HasUpcomingRuns ? ViewModel.ScheduleDescription + "\n" + ViewModel.UpcomingRuns : ViewModel.ScheduleDescription));
        row.AddPrefix(Decoration(LinuxIcons.Schedule, null));

        var (pause, pauseContent) = ContentButton(LinuxIcons.PauseSchedule[0], ViewModel.PauseLabel);
        pause.SetValign(Gtk.Align.Center);
        void ShowPause()
        {
            var icon = ViewModel.IsSchedulePaused ? LinuxIcons.Resume[0] : LinuxIcons.PauseSchedule[0];
            pauseContent.SetIconName(icon);
            pauseContent.SetLabel(ViewModel.PauseLabel);
            if (bin.GetCurrentBreakpoint() is null)
            {
                if (pause.GetChild() != pauseContent)
                {
                    pause.SetChild(pauseContent);
                }
            }
            else
            {
                pause.SetIconName(icon);
            }

            pause.SetTooltipText(ViewModel.PauseLabel);
            A11y.Label(pause, ViewModel.PauseLabel);
        }

        bindings.On(ViewModel, [nameof(OverviewViewModel.IsSchedulePaused), nameof(OverviewViewModel.PauseLabel)], ShowPause);
        bindings.Notify(bin, "current-breakpoint", ShowPause);
        bindings.Visible(pause, ViewModel, nameof(OverviewViewModel.CanPauseSchedule), () => ViewModel.CanPauseSchedule);
        bindings.Command(pause, ViewModel.TogglePauseCommand);
        row.AddSuffix(pause);

        var kind = Gtk.DropDown.NewFromStrings([Text.ScheduleManual, Text.ScheduleHourly, Text.ScheduleDaily, Text.ScheduleWeekly, Text.ScheduleCustom]);
        kind.SetValign(Gtk.Align.Center);
        bindings.Selected(kind, ViewModel, nameof(OverviewViewModel.ScheduleIndex), () => ViewModel.ScheduleIndex, index => ViewModel.ScheduleIndex = index);
        A11y.Rename(kind, Text.CommonSchedule);
        row.AddSuffix(kind);
        return row;
    }

    private Adw.ComboRow WeekdayRow()
    {
        var row = Rows.Combo(Text.OverviewDay, null, Gtk.StringList.New(ViewModel.Weekdays));
        row.SetUseSubtitle(false);
        bindings.Selected(row, ViewModel, nameof(OverviewViewModel.WeekdayIndex), () => ViewModel.WeekdayIndex, index => ViewModel.WeekdayIndex = index);
        bindings.Visible(row, ViewModel, nameof(OverviewViewModel.ShowsWeekday), () => ViewModel.ShowsWeekday);
        return row;
    }

    private Adw.ActionRow TimeRow()
    {
        var row = Rows.Action(Text.OverviewTime);
        row.SetActivatable(false);
        row.AddSuffix(time.Root);
        bindings.Visible(row, ViewModel, nameof(OverviewViewModel.ShowsTime), () => ViewModel.ShowsTime);
        return row;
    }

    private (Adw.EntryRow Row, Gtk.ListBoxRow Message) CronRows()
    {
        var row = Rows.Entry(Text.ScheduleCronLabel);
        row.SetName(CronRowName);
        row.SetInputHints(Gtk.InputHints.NoSpellcheck | Gtk.InputHints.NoEmoji);
        var focus = Gtk.EventControllerFocus.New();
        row.AddController(focus);
        var field = new CronField(() => ViewModel.CronDraft, text => ViewModel.CronDraft = text, () => row.GetText(), row.SetText, focus.GetContainsFocus);
        field.StoredChanged();
        row.SetShowApplyButton(true);
        bindings.On(ViewModel, nameof(OverviewViewModel.CronDraft), field.StoredChanged);
        bindings.Notify(row, "text", field.Edited);
        bindings.Connect(focus, static (focus, left) => focus.OnLeave += (_, _) => left(), field.Left);
        bindings.Visible(row, ViewModel, nameof(OverviewViewModel.ShowsCron), () => ViewModel.ShowsCron);

        var label = Gtk.Label.New(null);
        label.AddCssClass("caption");
        label.SetWrap(true);
        label.SetXalign(0);
        label.SetMarginTop(8);
        label.SetMarginBottom(8);
        label.SetMarginStart(12);
        label.SetMarginEnd(12);
        var message = Gtk.ListBoxRow.New();
        message.SetActivatable(false);
        message.SetSelectable(false);
        message.SetFocusable(false);
        message.SetChild(label);
        var editable = (Gtk.Widget)row.GetDelegate()!;
        var shownMessage = ViewModel.CronMessage;
        var shownInvalid = false;
        bindings.On(ViewModel, [nameof(OverviewViewModel.CronMessage), nameof(OverviewViewModel.CronMessageTint), nameof(OverviewViewModel.HasCronMessage), nameof(OverviewViewModel.ShowsCron)], () =>
        {
            var critical = ViewModel.HasCronMessage && ViewModel.CronMessageTint == StatusTint.Critical;
            var shown = ViewModel.ShowsCron && ViewModel.HasCronMessage;
            label.SetText(ViewModel.CronMessage);
            Toggle(label, "error", critical);
            Toggle(label, "dim-label", !critical);
            Toggle(row, "error", critical);
            message.SetVisible(shown);
            A11y.Description(editable, shown ? ViewModel.CronMessage : string.Empty);
            if (critical != shownInvalid)
            {
                shownInvalid = critical;
                A11y.Invalid(editable, critical);
            }

            if (ViewModel.CronMessage.Length > 0 && ViewModel.CronMessage != shownMessage)
            {
                A11y.Announce(label, ViewModel.CronMessage, Gtk.AccessibleAnnouncementPriority.High);
            }

            shownMessage = ViewModel.CronMessage;
        });

        void Commit()
        {
            if (field.Commit() && ViewModel.HasCronMessage && ViewModel.CronMessageTint == StatusTint.Critical)
            {
                A11y.Announce(label, ViewModel.CronMessage, Gtk.AccessibleAnnouncementPriority.High);
            }
        }

        bindings.Connect(row, static (row, commit) => row.OnApply += (_, _) => commit(), Commit);
        bindings.Connect(row, static (row, commit) => row.OnEntryActivated += (_, _) => commit(), Commit);
        return (row, message);
    }

    private static void Toggle(Gtk.Widget widget, string cssClass, bool on)
    {
        if (on)
        {
            widget.AddCssClass(cssClass);
        }
        else
        {
            widget.RemoveCssClass(cssClass);
        }
    }

    private Gtk.ListBoxRow FoldersRow()
    {
        var chips = Gtk.FlowBox.New();
        chips.SetHexpand(!Versions.Gtk(FlowBoxNaturalWidthFix));
        chips.SetValign(Gtk.Align.Center);
        chips.SetSelectionMode(Gtk.SelectionMode.None);
        chips.SetColumnSpacing(6);
        chips.SetRowSpacing(6);
        chips.SetMinChildrenPerLine(1);
        chips.SetMaxChildrenPerLine(4);
        chips.SetActivateOnSingleClick(false);
        bindings.On(ViewModel, nameof(OverviewViewModel.FolderPills), () =>
        {
            chips.RemoveAll();
            foreach (var folder in ViewModel.FolderPills)
            {
                chips.Append(Chip(folder));
                chips.GetLastChild()?.SetFocusable(false);
            }
        });

        var extra = Gtk.Label.New(null);
        extra.AddCssClass("caption");
        extra.AddCssClass("dim-label");
        extra.SetValign(Gtk.Align.Center);
        bindings.Text(extra, ViewModel, nameof(OverviewViewModel.ExtraFolderText), () => ViewModel.ExtraFolderText);
        bindings.Visible(extra, ViewModel, nameof(OverviewViewModel.HasExtraFolders), () => ViewModel.HasExtraFolders);

        var edit = Gtk.Button.NewWithLabel(Text.CommonEdit);
        edit.AddCssClass("flat");
        edit.SetValign(Gtk.Align.Center);
        bindings.Command(edit, status.AddFoldersCommand);

        var folders = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        folders.SetHexpand(true);
        folders.Append(chips);
        folders.Append(extra);
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        box.SetMarginTop(10);
        box.SetMarginBottom(10);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(folders);
        box.Append(edit);
        var row = Gtk.ListBoxRow.New();
        row.SetActivatable(false);
        row.SetSelectable(false);
        row.SetFocusable(false);
        row.SetChild(box);
        bindings.Visible(row, ViewModel, nameof(OverviewViewModel.HasFolders), () => ViewModel.HasFolders);
        return row;
    }

    private Gtk.Box Chip(FolderItem folder)
    {
        var icon = Gtk.Image.NewFromGicon(LinuxIcons.ForFolder(folder.Path, services.KnownFolders.Home, services.KnownFolders.Directories));
        icon.SetPixelSize(16);
        icon.AddCssClass("accent");
        A11y.Hidden(icon);
        var name = Gtk.Label.New(folder.Name);
        name.AddCssClass("caption");
        name.SetEllipsize(Pango.EllipsizeMode.End);
        name.SetMaxWidthChars(24);
        var chip = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        chip.SetHalign(Gtk.Align.Start);
        chip.AddCssClass("folder-chip");
        chip.SetTooltipText(folder.Path);
        A11y.Description(chip, folder.Path);
        chip.Append(icon);
        chip.Append(name);
        return chip;
    }

    private Gtk.ListBox FailureNotificationPrompt()
    {
        var row = Rows.Action(Text.OverviewNotifyTitle, Text.OverviewNotifyBody);
        row.AddPrefix(Decoration(LinuxIcons.FailureNotifications, "error"));
        var turnOn = Gtk.Button.NewWithLabel(Text.OverviewTurnOn);
        turnOn.SetValign(Gtk.Align.Center);
        bindings.Command(turnOn, ViewModel.TurnOnFailureNotificationsCommand);
        var dismiss = Gtk.Button.NewFromIconName(LinuxIcons.Dismiss[0]);
        dismiss.AddCssClass("flat");
        dismiss.AddCssClass("circular");
        dismiss.SetValign(Gtk.Align.Center);
        dismiss.SetTooltipText(Text.CommonDismiss);
        A11y.Label(dismiss, Text.CommonDismiss);
        bindings.Command(dismiss, ViewModel.DismissFailureHintCommand);
        row.AddSuffix(turnOn);
        row.AddSuffix(dismiss);
        var list = Notice(row);
        bindings.Visible(list, ViewModel, nameof(OverviewViewModel.ShowsFailureNotificationHint), () => ViewModel.ShowsFailureNotificationHint);
        return list;
    }
}
