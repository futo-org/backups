using System.Globalization;

using FutoBackups.Core.Models;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux;

public sealed class MainWindow : IDisposable
{
    public const string Overview = "overview";
    public const string Folders = "folders";
    public const string History = "history";
    public const string Settings = "settings";
    public const string UnderCards = "under-cards";

    private static readonly (string Tag, string Title, string[] Icon)[] PageList =
    [
        (Overview, Text.CommonOverview, LinuxIcons.SidebarOverview),
        (Folders, Text.CommonFolders, LinuxIcons.SidebarFolders),
        (History, Text.CommonHistory, LinuxIcons.SidebarHistory),
        (Settings, Text.SettingsTitle, LinuxIcons.SidebarSettings),
    ];

    private readonly AppServices services;
    private readonly Bindings bindings;
    private readonly Adw.ApplicationWindow window;
    private readonly Adw.ToastOverlay toasts;
    private readonly Gtk.Stack root;
    private readonly Adw.NavigationSplitView split;
    private readonly Gtk.ListBox nav;
    private readonly Adw.NavigationPage contentPage;
    private readonly Gtk.Stack pageActions;
    private readonly Gtk.Stack pages;
    private readonly Gtk.Button primaryAction;
    private readonly Adw.Banner secretsBanner;
    private readonly Adw.Banner updateBanner;
    private readonly Adw.Banner refusalBanner;
    private readonly CompletionGate completion = new();
    private readonly StatusAnnouncer announcer = new();
    private readonly FlowView flow;
    private readonly StartupFailureCard mainFailureCard;
    private readonly ErrorCard errorCard;
    private readonly Dictionary<string, IPage> created = [];
    private readonly Dictionary<string, Gtk.ListBoxRow> rows = [];
    private IPage? current;
    private bool? showingFlow;
    private bool compactHeader;
    private Adw.Toast? completionToast;
    private bool settlingStatus;
    private SignInDialog? signIn;
    private EnterKeyDialog? enterKey;

    public MainWindow(Adw.Application application, AppServices services)
    {
        this.services = services;
        Account = new AccountViewModel(services.Model);
        Flow = new FlowViewModel(services.Model, services.KnownFolders, services.Pickers, services.Dialogs, services.Clipboard, services.Browser, services.Updater, services.AppShell, services.Mounts, services.ConfirmSnapshotFoldersAsync);
        FlowFailure = new StartupFailureViewModel(services.Model);
        MainFailure = new StartupFailureViewModel(services.Model);

        window = Adw.ApplicationWindow.New(application);
        window.SetTitle(Text.CommonAppName);
        window.SetDefaultSize(980, 680);
        window.SetSizeRequest(360, 294);
        window.SetHideOnClose(true);
        bindings = new Bindings();

        toasts = Adw.ToastOverlay.New();
        root = Gtk.Stack.New();
        root.SetTransitionType(Gtk.StackTransitionType.Crossfade);
        root.SetTransitionDuration(200);
        root.SetHhomogeneous(false);
        toasts.SetChild(root);
        window.SetContent(toasts);

        flow = new FlowView(new FlowContext(services, Flow, FlowFailure, () => toasts));
        root.AddNamed(flow.Root, "flow");

        nav = Gtk.ListBox.New();
        nav.AddCssClass("navigation-sidebar");
        nav.SetSelectionMode(Gtk.SelectionMode.Browse);
        foreach (var (tag, title, icon) in PageList)
        {
            var row = SidebarRow(tag, title, icon);
            rows[tag] = row;
            nav.Append(row);
        }

        var navScroll = Gtk.ScrolledWindow.New();
        navScroll.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        navScroll.SetChild(nav);
        navScroll.SetVexpand(true);

        var sidebarTitle = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        var appName = Gtk.Label.New(Text.CommonAppName);
        appName.AddCssClass("heading");
        sidebarTitle.Append(appName);
        sidebarTitle.Append(AlphaBadge.Create());
        var sidebarHeader = Adw.HeaderBar.New();
        sidebarHeader.SetTitleWidget(sidebarTitle);
        var mainMenu = PrimaryMenu.ForMain();
        sidebarHeader.PackEnd(PrimaryMenu.Button(mainMenu));
        var sidebarView = Adw.ToolbarView.New();
        sidebarView.AddTopBar(sidebarHeader);
        sidebarView.SetContent(navScroll);
        sidebarView.AddBottomBar(AccountCard());
        var sidebarPage = Adw.NavigationPage.New(sidebarView, Text.CommonAppName);
        sidebarPage.SetTag("sidebar");

        pageActions = Gtk.Stack.New();
        pageActions.SetHhomogeneous(false);
        pageActions.SetTransitionType(Gtk.StackTransitionType.None);
        primaryAction = Gtk.Button.New();
        var contentMenu = PrimaryMenu.Button(mainMenu);
        contentMenu.SetVisible(false);
        var contentHeader = Adw.HeaderBar.New();
        contentHeader.PackStart(pageActions);
        contentHeader.PackEnd(contentMenu);
        var primaryHolder = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        primaryHolder.Append(primaryAction);
        contentHeader.PackEnd(primaryHolder);

        mainFailureCard = new StartupFailureCard(MainFailure, 840, services.RetryStart);
        errorCard = new ErrorCard(services.Status, services.Clipboard, () => toasts);
        pages = Gtk.Stack.New();
        pages.SetVexpand(true);
        pages.SetHexpand(true);
        pages.SetTransitionType(Gtk.StackTransitionType.None);
        secretsBanner = Banner(Text.SecretsInFileBanner, Text.CommonDismiss, services.Model.DismissFileSecretsNotice);
        updateBanner = Banner(string.Empty, Text.UpdatesRestartNow, services.Updater.OpenSoftware);
        refusalBanner = Banner(string.Empty, Text.CommonDismiss, () => services.Status.DismissRefusalCommand.Execute(null));
        var column = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        column.Append(secretsBanner);
        column.Append(updateBanner);
        column.Append(refusalBanner);
        column.Append(mainFailureCard.Root);
        column.Append(errorCard.Root);
        column.Append(pages);

        var contentView = Adw.ToolbarView.New();
        contentView.AddTopBar(contentHeader);
        contentView.SetContent(column);
        contentPage = Adw.NavigationPage.New(contentView, Text.CommonOverview);
        contentPage.SetTag("content");

        split = Adw.NavigationSplitView.New();
        split.SetMinSidebarWidth(220);
        split.SetMaxSidebarWidth(280);
        split.SetSidebarWidthFraction(0.25);
        split.SetSidebar(sidebarPage);
        split.SetContent(contentPage);
        root.AddNamed(split, "main");

        var narrow = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 640sp"));
        narrow.AddSetter(split, "collapsed", new GObject.Value(true));
        narrow.AddSetter(contentMenu, "visible", new GObject.Value(true));
        window.AddBreakpoint(narrow);
        var compact = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 520sp"));
        compact.AddSetter(split, "collapsed", new GObject.Value(true));
        compact.AddSetter(contentMenu, "visible", new GObject.Value(true));
        compact.AddSetter(primaryHolder, "visible", new GObject.Value(false));
        bindings.Signal<Adw.Breakpoint>(handler => compact.OnApply += handler, handler => compact.OnApply -= handler, (_, _) => CompactHeader(true));
        bindings.Signal<Adw.Breakpoint>(handler => compact.OnUnapply += handler, handler => compact.OnUnapply -= handler, (_, _) => CompactHeader(false));
        window.AddBreakpoint(compact);

        nav.OnRowSelected += (_, args) =>
        {
            if (args.Row?.GetName() is { Length: > 0 } tag)
            {
                ShowPage(tag);
            }
        };
        nav.OnRowActivated += (_, _) => split.SetShowContent(true);
        bindings.Notify(split, "show-content", ContentShownChanged);
        bindings.Notify(split, "collapsed", ContentShownChanged);
        bindings.Notify(window, "is-active", () =>
        {
            if (!window.GetIsActive())
            {
                (created.GetValueOrDefault(Settings) as SettingsPage)?.ViewModel.HideRecoveryKeyOnDeactivate();
            }
        });

        bindings.On(services.Status, [nameof(StatusViewModel.ShowsCancelAction), nameof(StatusViewModel.CancelActionLabel)], UpdatePrimaryAction);
        bindings.On(services.Status, nameof(StatusViewModel.StatusTitle), SettleStatusSoon);
        bindings.On(services.Shell, nameof(ShellViewModel.ShowsFlowPage), ShowsFlowPageChanged);
        bindings.On(services.Shell, [nameof(ShellViewModel.IsCompletionOpen), nameof(ShellViewModel.CompletionTitle), nameof(ShellViewModel.CompletionMessage), nameof(ShellViewModel.CompletionTint)], CompletionChanged);
        bindings.On(services.Model, nameof(services.Model.Config), RefreshBanners);
        bindings.On(services.Updater, nameof(services.Updater.ReadyVersion), RefreshBanners);
        bindings.On(services.Status, [nameof(StatusViewModel.HasRefusal), nameof(StatusViewModel.RefusalText)], ShowRefusal);
        services.SecretStorageChanged += RefreshBanners;
        bindings.OnDispose(() => services.SecretStorageChanged -= RefreshBanners);
        bindings.On(services.Shell, nameof(ShellViewModel.WaitingLogin), ShowSignInWhenWaiting);
        bindings.On(services.Shell, nameof(ShellViewModel.IsKeyEntryOverMain), ShowEnterKeyWhenNeeded);
        bindings.Notify(mainFailureCard.Root, "reveal-child", MarkPagesUnderCards);
        bindings.Notify(errorCard.Root, "reveal-child", MarkPagesUnderCards);
        MarkPagesUnderCards();
        services.Dialogs.Closed += DialogClosed;
        bindings.OnDispose(() => services.Dialogs.Closed -= DialogClosed);
        SelectFirstPageWhenShown();
        ShowSignInWhenWaiting();
    }

    public Adw.ApplicationWindow Window => window;

    public Adw.ToastOverlay Toasts => toasts;

    public AccountViewModel Account { get; }

    public FlowViewModel Flow { get; }

    public FlowView FlowView => flow;

    public StartupFailureViewModel FlowFailure { get; }

    public StartupFailureViewModel MainFailure { get; }

    public bool ShowsMain => !services.Shell.ShowsFlowPage;

    public string? CurrentPage => current?.Tag;

    public HistoryPage? ShownHistory => ShowsMain && (!split.GetCollapsed() || split.GetShowContent()) ? current as HistoryPage : null;

    public event Action? PageChanged;

    public IPage? CreatedPage(string tag) => created.GetValueOrDefault(tag);

    public void HideRecoveryKey() => (created.GetValueOrDefault(Settings) as SettingsPage)?.ViewModel.HideRecoveryKey();

    public Task SaveDraftsAsync() => created.GetValueOrDefault(Settings) is SettingsPage settings ? settings.SaveDraftsAsync() : Task.CompletedTask;

    public Task CommitDraftsAsync() => created.GetValueOrDefault(Settings) is SettingsPage settings ? settings.CommitDraftsAsync() : Task.CompletedTask;

    public IReadOnlyList<string> UnsavedSettings() => created.GetValueOrDefault(Settings) is SettingsPage settings ? settings.UnsavedSettings() : [];

    public void RevealPage(string tag)
    {
        if (!ShowsMain || !rows.TryGetValue(tag, out var row)) return;
        nav.SelectRow(row);
        split.SetShowContent(true);
    }

    public void ShowSidebar() => split.SetShowContent(false);

    public void WindowShown()
    {
        Apply(completion.WindowShown(services.Shell.IsCompletionOpen, CurrentCompletion()));
        if (ShowsMain && current?.Tag == Overview)
        {
            services.Snapshots.RefreshNotice();
        }
    }

    public void Dispose()
    {
        ForgetPages();
        flow.Dispose();
        mainFailureCard.Dispose();
        errorCard.Dispose();
        bindings.Dispose();
        Account.Dispose();
        Flow.Dispose();
        FlowFailure.Dispose();
        MainFailure.Dispose();
    }

    private Gtk.ListBoxRow SidebarRow(string tag, string title, string[] icon)
    {
        var image = LinuxIcons.Image(icon);
        A11y.Hidden(image);
        var label = Gtk.Label.New(title);
        label.SetHexpand(true);
        label.SetXalign(0);
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        box.Append(image);
        box.Append(label);
        var row = Gtk.ListBoxRow.New();
        row.SetName(tag);
        row.SetChild(box);
        A11y.Label(row, title);
        if (tag == Overview)
        {
            var progress = Gtk.Label.New(null);
            progress.AddCssClass("dim-label");
            progress.AddCssClass("numeric");
            bindings.Text(progress, services.Status, nameof(StatusViewModel.SidebarProgress), () => services.Status.SidebarProgress);
            bindings.Visible(progress, services.Status, nameof(StatusViewModel.HasSidebarProgress), () => services.Status.HasSidebarProgress);
            box.Append(progress);
            var attention = LinuxIcons.Image(LinuxIcons.NeedsAttention);
            attention.AddCssClass("warning");
            A11y.Hidden(attention);
            bindings.Visible(attention, services.Status, nameof(StatusViewModel.NeedsAttention), () => AttentionMark.Of(services.Status).Shown);
            box.Append(attention);
            bindings.On(services.Status, [nameof(StatusViewModel.NeedsAttention), nameof(StatusViewModel.StatusTitle), nameof(StatusViewModel.SidebarProgress)], () => A11y.Description(row, AttentionMark.Of(services.Status).RowDescription));
        }

        return row;
    }

    private Gtk.Box AccountCard()
    {
        var avatar = Adw.Avatar.New(32, Account.Email, true);
        A11y.Hidden(avatar);
        var email = Gtk.Label.New(null);
        email.AddCssClass("caption-heading");
        email.SetXalign(0);
        email.SetEllipsize(Pango.EllipsizeMode.Middle);
        var server = Gtk.Label.New(null);
        server.AddCssClass("caption");
        server.AddCssClass("dim-label");
        server.SetXalign(0);
        server.SetEllipsize(Pango.EllipsizeMode.End);
        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        text.SetValign(Gtk.Align.Center);
        text.SetHexpand(true);
        text.Append(email);
        text.Append(server);
        var card = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        card.AddCssClass("card");
        card.AddCssClass("account-card");
        card.SetMarginStart(12);
        card.SetMarginEnd(12);
        card.SetMarginTop(12);
        card.SetMarginBottom(12);
        card.Append(avatar);
        card.Append(text);
        bindings.On(Account, nameof(AccountViewModel.Email), () =>
        {
            email.SetText(Account.Email);
            email.SetTooltipText(Account.Email);
            avatar.SetText(Account.Email);
        });
        bindings.Text(server, Account, nameof(AccountViewModel.ServerLine), () => Account.ServerLine);
        return card;
    }

    private void ShowPage(string tag)
    {
        if (current?.Tag == tag) return;
        current?.Hidden();
        if (!created.TryGetValue(tag, out var page))
        {
            page = CreatePage(tag);
            page.Compact = compactHeader;
            created[tag] = page;
            pages.AddNamed(page.Root, tag);
            pageActions.AddNamed(page.HeaderStart ?? Gtk.Box.New(Gtk.Orientation.Horizontal, 0), tag);
        }

        current = page;
        pages.SetVisibleChildName(tag);
        pageActions.SetVisibleChildName(tag);
        contentPage.SetTitle(page.Title);
        primaryAction.SetVisible(tag != Overview);
        RefreshBanners();
        page.Shown();
        PageChanged?.Invoke();
    }

    private void ContentShownChanged()
    {
        if (current is SettingsPage settings)
        {
            if (!split.GetCollapsed() || split.GetShowContent())
            {
                settings.Shown();
            }
            else
            {
                settings.Hidden();
            }
        }

        PageChanged?.Invoke();
    }

    private void CompactHeader(bool compact)
    {
        compactHeader = compact;
        foreach (var page in created.Values)
        {
            page.Compact = compact;
        }
    }

    private IPage CreatePage(string tag) => tag switch
    {
        Overview => new OverviewPage(new OverviewViewModel(services.Model, services.Dialogs), services),
        Folders => new FoldersPage(new FoldersViewModel(services.Model, services.KnownFolders, services.Pickers, services.Dialogs, services.FileReveal, (path, folders) => Task.Run(() => NativePath.InFolders(path, folders))), services),
        History => new HistoryPage(new HistoryViewModel(services.Model, services.Pickers, services.Dialogs, services.FileReveal), services, () => toasts, () => PageChanged?.Invoke()),
        Settings => new SettingsPage(new SettingsViewModel(services.Model, services.Updater, services.Dialogs, services.Browser), services, () => toasts),
        _ => Placeholder(tag),
    };

    private static PlaceholderPage Placeholder(string tag)
    {
        var (_, title, icon) = PageList.First(entry => entry.Tag == tag);
        return new PlaceholderPage(tag, title, icon);
    }

    private void ForgetPages()
    {
        current?.Hidden();
        current = null;
        foreach (var page in created.Values)
        {
            pages.Remove(page.Root);
            if (pageActions.GetChildByName(page.Tag) is { } actions)
            {
                pageActions.Remove(actions);
            }

            page.Dispose();
        }

        created.Clear();
        nav.UnselectAll();
        RefreshBanners();
    }

    private void SelectFirstPageWhenShown()
    {
        if (!ShowsMain) return;
        if (current?.Tag != Overview)
        {
            if (nav.GetSelectedRow() == rows[Overview])
            {
                ShowPage(Overview);
            }
            else
            {
                nav.SelectRow(rows[Overview]);
            }
        }

        split.SetShowContent(true);
    }

    private void ShowsFlowPageChanged()
    {
        var showsFlow = services.Shell.ShowsFlowPage;
        if (showingFlow == showsFlow) return;
        showingFlow = showsFlow;
        if (showsFlow)
        {
            root.SetVisibleChildName("flow");
            ForgetPages();
        }
        else
        {
            SelectFirstPageWhenShown();
            root.SetVisibleChildName("main");
        }

        FocusVisibleRoot();
        PageChanged?.Invoke();
    }

    private void FocusVisibleRoot()
    {
        if (!window.GetVisible()) return;
        if (!ShowsMain)
        {
            flow.Focus();
            return;
        }

        if (split.GetCollapsed() && split.GetShowContent())
        {
            if (window.GetFocus()?.IsAncestor(contentPage) != true)
            {
                contentPage.ChildFocus(Gtk.DirectionType.TabForward);
            }

            return;
        }

        (nav.GetSelectedRow() ?? (Gtk.Widget)nav).GrabFocus();
    }

    private void DialogClosed() => GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
    {
        ShowSignInWhenWaiting();
        ShowEnterKeyWhenNeeded();
        return false;
    }));

    private void ShowSignInWhenWaiting()
    {
        if (services.Shell.WaitingLogin is not { } waiting)
        {
            signIn?.ForceClose();
            return;
        }

        if (signIn is not null || services.Dialogs.IsOpen) return;
        signIn = SignInDialog.Present(services, waiting, () =>
        {
            signIn = null;
            Execute(services.Shell.CancelLoginCommand);
        });
    }

    private void ShowEnterKeyWhenNeeded()
    {
        if (!services.Shell.IsKeyEntryOverMain)
        {
            enterKey?.ForceClose();
            return;
        }

        if (enterKey is not null || services.Dialogs.IsOpen) return;
        enterKey = EnterKeyDialog.Present(services, Flow, () =>
        {
            enterKey = null;
            if (services.Shell.IsKeyEntryOverMain)
            {
                Execute(Flow.EntryBackCommand);
            }
        });
    }

    private static void Execute(System.Windows.Input.ICommand command)
    {
        if (command.CanExecute(null))
        {
            command.Execute(null);
        }
    }

    private void MarkPagesUnderCards()
    {
        if (mainFailureCard.Root.GetRevealChild() || errorCard.Root.GetRevealChild())
        {
            pages.AddCssClass(UnderCards);
        }
        else
        {
            pages.RemoveCssClass(UnderCards);
        }
    }

    private void UpdatePrimaryAction()
    {
        if (services.Status.ShowsCancelAction)
        {
            primaryAction.SetLabel(services.Status.CancelActionLabel);
            primaryAction.RemoveCssClass("suggested-action");
            primaryAction.SetActionName("app.cancel");
        }
        else
        {
            primaryAction.SetLabel(Text.CommonBackUpNow);
            primaryAction.AddCssClass("suggested-action");
            primaryAction.SetActionName("app.backup-now");
        }
    }

    private static Adw.Banner Banner(string title, string button, Action clicked)
    {
        var banner = Adw.Banner.New(title);
        banner.SetUseMarkup(false);
        banner.SetButtonLabel(button);
        banner.OnButtonClicked += (_, _) => clicked();
        return banner;
    }

    private void RefreshBanners()
    {
        var onOverview = ShowsMain && current?.Tag == Overview;
        secretsBanner.SetRevealed(onOverview && services.SecretStorage == SecretStorage.File && services.Model.Config.FileSecretsNoticeDismissedAt is null);
        if (services.Updater.ReadyVersion is { } version)
        {
            updateBanner.SetTitle(string.Format(CultureInfo.CurrentCulture, Text.SettingsUpdateReady, version));
        }

        updateBanner.SetRevealed(onOverview && services.Updater.ReadyVersion is not null);
    }

    private void ShowRefusal()
    {
        var status = services.Status;
        var shown = refusalBanner.GetRevealed() ? refusalBanner.GetTitle() : null;
        if (status.HasRefusal && status.RefusalText != shown)
        {
            refusalBanner.SetTitle(status.RefusalText);
            A11y.Announce(toasts, status.RefusalText, Gtk.AccessibleAnnouncementPriority.Medium);
        }

        refusalBanner.SetRevealed(status.HasRefusal);
    }

    private Completion CurrentCompletion() => new(services.Shell.CompletionTitle, services.Shell.CompletionMessage, services.Shell.CompletionTint);

    private void CompletionChanged() => Apply(completion.Changed(services.Shell.IsCompletionOpen, CurrentCompletion(), window.GetVisible()));

    private void Apply(CompletionStep step)
    {
        if (step is CompletionStep.Show or CompletionStep.Dismiss)
        {
            var open = completionToast;
            completionToast = null;
            open?.Dismiss();
        }

        if (step == CompletionStep.Show)
        {
            ShowCompletion();
        }
    }

    private void ShowCompletion()
    {
        var shell = services.Shell;
        var serious = shell.CompletionTint is StatusTint.Caution or StatusTint.Critical;
        var toast = Toaster.Plain(shell.CompletionTitle);
        toast.SetTimeout(serious ? 10u : 5u);
        toast.SetPriority(Adw.ToastPriority.High);
        toast.OnDismissed += (_, _) =>
        {
            if (completionToast != toast) return;
            completionToast = null;
            completion.Dismissed();
            services.Shell.IsCompletionOpen = false;
        };
        completionToast = toast;
        Toaster.Add(toasts, toast);
        A11y.Announce(toasts, StatusAnnouncer.CompletionAnnouncement(shell.CompletionTitle, shell.CompletionMessage, Versions.Adw(6)), Gtk.AccessibleAnnouncementPriority.Medium);
        announcer.CompletionShown(shell.CompletionTitle);
        SettleStatusSoon();
    }

    private void SettleStatusSoon()
    {
        if (settlingStatus) return;
        settlingStatus = true;
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
        {
            settlingStatus = false;
            if (announcer.Settle(services.Status.StatusTitle, ShowsMain) is { } title)
            {
                A11y.Announce(toasts, title, Gtk.AccessibleAnnouncementPriority.Medium);
            }

            return false;
        }));
    }
}
