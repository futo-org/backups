using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public sealed class SettingsPage : IPage
{
    private readonly Bindings bindings = new();
    private readonly Adw.PreferencesPage page;
    private readonly SettingsDrafts drafts;
    private readonly SettingsContext context;
    private readonly SpeedTestViewModel speedTest;
    private readonly RecoveryKeyCardViewModel revealedKey;

    public SettingsPage(SettingsViewModel settings, AppServices services, Func<Adw.ToastOverlay> toasts)
    {
        ViewModel = settings;
        drafts = SettingsDrafts.For(settings);
        page = Adw.PreferencesPage.New();
        page.SetName(MainWindow.Settings);
        page.SetHexpand(true);
        speedTest = new SpeedTestViewModel(services.Model, services.Dialogs);
        bindings.Add(speedTest);
        context = new SettingsContext(services, settings, speedTest, bindings, toasts);
        revealedKey = new RecoveryKeyCardViewModel(services.Clipboard, services.Pickers, services.KeyFiles, services.KeyPrinter);
        bindings.On(settings, nameof(SettingsViewModel.RevealedKey), () =>
        {
            drafts.RevealedKeyChanged(settings.IsKeyRevealed, page.GetMapped() && page.GetRoot() is Gtk.Window window && window.GetIsActive());
            FollowRevealedKey();
        });
        bindings.On(revealedKey.SaveCommand, nameof(IAsyncRelayCommand.IsRunning), FollowRevealedKey);
        bindings.On(revealedKey.PrintCommand, nameof(IAsyncRelayCommand.IsRunning), FollowRevealedKey);

        Adw.PreferencesGroup[] groups =
        [
            AccountGroup.Create(context),
            OtherDevicesGroup.Create(context),
            ScheduleGroup.Create(context),
            BandwidthGroup.Create(context),
            SnapshotsGroup.Create(context),
            GeneralGroup.Create(context),
            SecurityGroup.Create(context, revealedKey, XdgDirectories.Current().SecretsFile),
            DiskSnapshotsGroup.Create(context),
            DiagnosticsGroup.Create(context),
            HelpGroup.Create(context, page),
            UpdatesGroup.Create(context),
            AdvancedGroup.Create(context),
            .. Server(settings, services),
            RemoveGroup.Create(context),
            AboutGroup.Create(context),
        ];
        foreach (var group in groups)
        {
            page.Add(group);
        }

        bindings.Signal<Gtk.Widget>(handler => page.OnUnmap += handler, handler => page.OnUnmap -= handler, (_, _) => settings.HideRecoveryKey());
        ReleaseFocusOnPressOutsideEntries();
    }

    public SettingsViewModel ViewModel { get; }

    public string Tag => MainWindow.Settings;

    public string Title => Text.SettingsTitle;

    public Gtk.Widget Root => page;

    public Gtk.Widget? HeaderStart => null;

    public bool Compact
    {
        get => context.Compact;
        set => context.Compact = value;
    }

    public void Shown()
    {
        drafts.Shown();
        _ = Guard.Task(speedTest.RefreshAsync());
        context.Services.Snapshots.Refresh();
    }

    public void Hidden() => _ = Guard.Task(drafts.LeaveAsync());

    public Task SaveDraftsAsync() => drafts.LeaveAsync();

    public Task CommitDraftsAsync() => drafts.CommitAllAsync();

    public IReadOnlyList<string> UnsavedSettings() => drafts.Unsaved();

    public void Dispose()
    {
        bindings.Dispose();
        ViewModel.Dispose();
    }

    private bool ExportingKey => revealedKey.SaveCommand.IsRunning || revealedKey.PrintCommand.IsRunning;

    private void FollowRevealedKey()
    {
        if (ViewModel.RevealedKey is { } key)
        {
            revealedKey.Key = key;
        }
        else if (!ExportingKey)
        {
            revealedKey.Key = string.Empty;
        }
    }

    private Adw.PreferencesGroup[] Server(SettingsViewModel settings, AppServices services)
    {
        if (!settings.AllowsServerSelection) return [];
        var server = new ServerEditorGroup(services.Model);
        bindings.Add(server);
        var group = (Adw.PreferencesGroup)server.Root;
        group.SetHexpand(true);
        return [group];
    }

    private void ReleaseFocusOnPressOutsideEntries()
    {
        var press = Gtk.GestureClick.New();
        press.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        void Pressed(Gtk.GestureClick sender, Gtk.GestureClick.PressedSignalArgs args)
        {
            if (page.GetRoot() is not Gtk.Window window || window.GetFocus() is not { } focus) return;
            var entry = focus as Gtk.Entry ?? focus.GetAncestor(Gtk.Entry.GetGType()) as Gtk.Entry;
            if (entry is null) return;
            var target = page.Pick(args.X, args.Y, Gtk.PickFlags.Default);
            if (target is null || (target != entry && !target.IsAncestor(entry)))
            {
                window.SetFocus(null);
            }
        }

        bindings.Signal<Gtk.GestureClick, Gtk.GestureClick.PressedSignalArgs>(handler => press.OnPressed += handler, handler => press.OnPressed -= handler, Pressed);
        page.AddController(press);
    }
}
