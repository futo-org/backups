using System.Windows.Input;

using FutoBackups.Core.Models;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public readonly record struct FlowPosition(AppStage Stage, RecoveryKeyStep? KeyStep, LoginState Login, int OnboardingIndex, bool ShowsEntryBack, bool CheckingKey = false, bool Verifying = false, bool ChoosingS3 = false, bool S3FormBusy = false)
{
    public static FlowPosition Of(FlowViewModel flow) =>
        new(flow.Stage, flow.Model.RecoveryKeyStep, flow.Model.Login, flow.OnboardingIndex, flow.ShowsEntryBack, flow.EnterKeyCommand.IsRunning, flow.ChooseRepositoryCommand.IsRunning, flow.IsChoosingS3, flow.S3Form.IsBusy);
}

public sealed class FlowView : IDisposable
{
    public const string Launching = "launching";
    public const string Telemetry = "telemetry";
    public const string Welcome = "welcome";
    public const string Storage = "storage";
    public const string Save = "save";
    public const string Confirm = "confirm";
    public const string Choose = "choose";
    public const string Entry = "entry";
    public const string Folders = "folders";
    public const string Ready = "ready";

    private const int MostBackSteps = 3;

    private readonly FlowContext context;
    private readonly Adw.NavigationView nav;
    private readonly Bindings bindings = new();
    private readonly List<IFlowPage> pages;
    private readonly SaveKeyPage save;
    private IReadOnlyList<string>? replaceAfterPush;
    private bool syncing;
    private bool pending;
    private bool disposed;

    public FlowView(FlowContext context)
    {
        this.context = context;
        nav = Adw.NavigationView.New();
        nav.SetPopOnEscape(true);
        nav.SetAnimateTransitions(true);
        context.VisiblePage = nav.GetVisiblePage;
        save = new SaveKeyPage(context);
        WelcomePage = new WelcomePage(context);
        pages =
        [
            new LaunchingPage(context),
            new TelemetryPage(context),
            WelcomePage,
            new StoragePage(context),
            save,
            new ConfirmKeyPage(context),
            new ChooseBackupPage(context),
            new EnterKeyPage(context),
            new FoldersStepPage(context),
            new ReadyPage(context),
        ];
        foreach (var page in pages)
        {
            nav.Add(page.Page);
            var shown = page;
            void Shown(Adw.NavigationPage sender, EventArgs args) => PageShown(shown);
            page.Page.OnShown += Shown;
            bindings.OnDispose(() => shown.Page.OnShown -= Shown);
        }

        void Popped(Adw.NavigationView sender, Adw.NavigationView.PoppedSignalArgs args) => UserPopped();
        nav.OnPopped += Popped;
        bindings.OnDispose(() => nav.OnPopped -= Popped);
        nav.AddController(RootKeys());

        var bin = Adw.BreakpointBin.New();
        bin.SetSizeRequest(360, 294);
        bin.SetChild(nav);
        var compact = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 400sp"));
        void Applied(Adw.Breakpoint sender, EventArgs args) => save.Compact = true;
        void Unapplied(Adw.Breakpoint sender, EventArgs args) => save.Compact = false;
        compact.OnApply += Applied;
        compact.OnUnapply += Unapplied;
        bindings.OnDispose(() =>
        {
            compact.OnApply -= Applied;
            compact.OnUnapply -= Unapplied;
        });
        bin.AddBreakpoint(compact);
        Root = bin;

        bindings.OnAny(context.Flow, Schedule);
        bindings.On(context.Flow.EnterKeyCommand, nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning), Schedule);
        bindings.On(context.Flow.ChooseRepositoryCommand, nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning), Schedule);
        bindings.On(context.Flow.S3Form, nameof(S3StorageFormViewModel.IsBusy), Schedule);
        bindings.On(context.Services.Shell, nameof(ShellViewModel.ShowsFlowPage), Schedule);
        Sync();
    }

    public Gtk.Widget Root { get; }

    public WelcomePage WelcomePage { get; }

    public RecoveryKeyCardViewModel SaveCard => save.CardViewModel;

    public IReadOnlyList<string> Stack
    {
        get
        {
            var stack = nav.GetNavigationStack();
            try
            {
                var tags = new List<string>();
                for (uint index = 0; index < stack.GetNItems(); index++)
                {
                    if (stack.GetObject(index) is Adw.NavigationPage page && page.GetTag() is { } tag)
                    {
                        tags.Add(tag);
                    }
                }

                return tags;
            }
            finally
            {
                (stack as IDisposable)?.Dispose();
            }
        }
    }

    public static IReadOnlyList<string>? Chain(FlowPosition position) => position.Stage switch
    {
        AppStage.Launching => [Launching],
        AppStage.TelemetryConsent => [Telemetry],
        AppStage.Welcome => position.ChoosingS3 ? [Welcome, Storage] : [Welcome],
        AppStage.RecoveryKey => position.KeyStep switch
        {
            RecoveryKeyStep.Confirm => [Save, Confirm],
            RecoveryKeyStep.ChooseRepository => [Save, Choose],
            RecoveryKeyStep.RepositoryKey => [Save, Choose, Entry],
            RecoveryKeyStep.NewBackupKey { Repositories.Count: > 0 } => [Save, Choose, Entry],
            RecoveryKeyStep.NewBackupKey => [Save, Entry],
            RecoveryKeyStep.ImportKey => [Entry],
            _ => [Save],
        },
        AppStage.Onboarding => position.OnboardingIndex == 1 ? [Folders, Ready] : [Folders],
        _ => null,
    };

    public static bool CanPop(string tag, FlowPosition position, IReadOnlyList<string> chain) => tag switch
    {
        Confirm or Ready => true,
        Storage => !position.S3FormBusy,
        Choose => !position.Verifying,
        Entry => position.ShowsEntryBack && !position.CheckingKey && chain.Count > 1,
        _ => false,
    };

    public static ICommand? BackCommand(string tag, FlowViewModel flow) => tag switch
    {
        Confirm => flow.ViewKeyAgainCommand,
        Storage => flow.S3Form.CancelCommand,
        Choose => flow.ChooseBackCommand,
        Entry => flow.EntryBackCommand,
        Ready => flow.ReadyBackCommand,
        _ => null,
    };

    public static bool HoldsBack(FlowPosition position) => position.S3FormBusy && Chain(position) is [.., Storage];

    public void Focus()
    {
        if (pages.FirstOrDefault(page => page.Page == nav.GetVisiblePage()) is { } visible)
        {
            visible.Focus();
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        bindings.Dispose();
        foreach (var page in pages)
        {
            page.Dispose();
        }
    }

    private FlowPosition Position => FlowPosition.Of(context.Flow);

    private Gtk.ShortcutController RootKeys()
    {
        var keys = Gtk.ShortcutController.New();
        keys.SetPropagationPhase(Gtk.PropagationPhase.Bubble);
        keys.SetScope(Gtk.ShortcutScope.Local);
        var back = Gtk.CallbackAction.New((_, _) => !disposed && (HoldsBack(Position) || context.Flow.GoBack()));
        var alt = Gtk.Widget.GetDefaultDirection() == Gtk.TextDirection.Rtl ? "<Alt>Right" : "<Alt>Left";
        keys.AddShortcut(Gtk.Shortcut.New(Gtk.ShortcutTrigger.ParseString("Escape"), back));
        keys.AddShortcut(Gtk.Shortcut.New(Gtk.ShortcutTrigger.ParseString(alt), back));
        return keys;
    }

    private void Schedule()
    {
        if (pending || disposed || !context.Services.Shell.ShowsFlowPage) return;
        pending = true;
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_HIGH_IDLE, Guard.Source(() =>
        {
            pending = false;
            Sync();
            return false;
        }));
    }

    private void Sync()
    {
        if (disposed || !context.Services.Shell.ShowsFlowPage || Chain(Position) is not { Count: > 0 } chain) return;
        var stack = Stack;
        if (!stack.SequenceEqual(chain))
        {
            syncing = true;
            try
            {
                Move(stack, chain);
            }
            finally
            {
                syncing = false;
            }
        }

        foreach (var page in pages)
        {
            page.Page.SetCanPop(CanPop(page.Tag, Position, chain));
        }
    }

    private void Move(IReadOnlyList<string> stack, IReadOnlyList<string> chain)
    {
        var top = chain[^1];
        replaceAfterPush = null;
        if (chain.Count == stack.Count + 1 && stack.SequenceEqual(chain.Take(stack.Count)))
        {
            nav.PushByTag(top);
        }
        else if (chain.Count < stack.Count && stack.Take(chain.Count).SequenceEqual(chain))
        {
            nav.PopToTag(top);
        }
        else if (!stack.Contains(top))
        {
            replaceAfterPush = chain;
            nav.PushByTag(top);
        }
        else
        {
            nav.ReplaceWithTags([.. chain]);
        }
    }

    private void PageShown(IFlowPage page)
    {
        if (disposed) return;
        if (replaceAfterPush is { } wanted && wanted[^1] == page.Tag)
        {
            replaceAfterPush = null;
            if (Chain(Position) is { } chain && chain.SequenceEqual(wanted) && !Stack.SequenceEqual(wanted))
            {
                syncing = true;
                try
                {
                    nav.ReplaceWithTags([.. wanted]);
                }
                finally
                {
                    syncing = false;
                }
            }
        }

        if (nav.GetVisiblePage() == page.Page)
        {
            page.Focus();
        }
    }

    private void UserPopped()
    {
        if (syncing || disposed) return;
        var target = nav.GetVisiblePage()?.GetTag();
        for (var step = 0; step < MostBackSteps; step++)
        {
            if (Chain(Position) is not { Count: > 0 } chain || chain[^1] == target || HoldsBack(Position)) break;
            if (BackCommand(chain[^1], context.Flow) is not { } back || !back.CanExecute(null)) break;
            back.Execute(null);
        }

        Schedule();
    }
}
