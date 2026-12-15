using System.Globalization;

using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform.Tray;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux;

public sealed record TrayInput(
    string CompactTitle,
    bool HasProgress,
    string ProgressText,
    string LastBackupText,
    string NextBackup,
    bool ShowsCancelAction,
    string CancelActionLabel,
    bool CanBackUp,
    bool NeedsAttention,
    StatusTint Tint)
{
    public static TrayInput From(StatusViewModel status) => new(
        status.CompactTitle,
        status.HasProgress,
        status.ProgressText,
        status.LastBackupText,
        status.NextBackup,
        status.ShowsCancelAction,
        status.CancelActionLabel,
        status.CanBackUp,
        status.NeedsAttention,
        status.Tint);
}

public enum TrayAction
{
    None,
    BackUp,
    Cancel,
    Open,
    Help,
    Quit,
}

public sealed class TrayController : IAsyncDisposable
{
    public const int StatusItem = 1;
    public const int LastBackupItem = 2;
    public const int NextBackupItem = 3;
    public const int BackUpItem = 5;
    public const int OpenItem = 6;
    public const int HelpItem = 7;
    public const int QuitItem = 9;
    public const int CancelItem = 10;

    private readonly AppServices services;
    private readonly string? sessionAddress;
    private DBusConnection? session;
    private readonly Action showWindow;
    private readonly Action requestQuit;
    private readonly Bindings bindings = new();
    private StatusNotifierTray? tray;
    private bool pending;
    private bool disposed;

    private TrayController(AppServices services, string? sessionAddress, Action showWindow, Action requestQuit)
    {
        this.services = services;
        this.sessionAddress = sessionAddress;
        this.showWindow = showWindow;
        this.requestQuit = requestQuit;
    }

    public bool IsRegistered => tray?.IsRegistered == true;

    public string? ActivationToken { get; set; }

    public static string IconThemePath
    {
        get
        {
            var bundled = Path.Combine(AppContext.BaseDirectory, "icons");
            return Directory.Exists(bundled) ? bundled : "/usr/share/icons/hicolor";
        }
    }

    public static TrayController Start(AppServices services, string? sessionAddress, Action showWindow, Action requestQuit)
    {
        var controller = new TrayController(services, sessionAddress, showWindow, requestQuit);
        _ = Guard.Task(controller.StartAsync());
        return controller;
    }

    public static TrayState Build(TrayInput input)
    {
        var title = input.HasProgress ? string.Format(CultureInfo.CurrentCulture, Text.TrayStatusProgress, input.CompactTitle, input.ProgressText) : input.CompactTitle;
        var attention = input.NeedsAttention || input.Tint is StatusTint.Critical or StatusTint.Caution;
        return new TrayState(
            LinuxIcons.Tray,
            Text.CommonAppName,
            title,
            attention ? TrayStatus.NeedsAttention : TrayStatus.Active,
            [
                new(StatusItem, title, Enabled: false),
                new(LastBackupItem, string.Format(CultureInfo.CurrentCulture, Text.TrayLastBackup, input.LastBackupText), Enabled: false),
                new(NextBackupItem, string.Format(CultureInfo.CurrentCulture, Text.TrayNextBackup, input.NextBackup), Enabled: false),
                TrayMenuItem.Separator(4),
                input.ShowsCancelAction ? new(CancelItem, input.CancelActionLabel) : new(BackUpItem, Text.CommonBackUpNow, input.CanBackUp),
                new(OpenItem, Text.TrayOpen),
                new(HelpItem, Text.CommonAppHelp),
                TrayMenuItem.Separator(8),
                new(QuitItem, Text.TrayQuit),
            ]);
    }

    public async ValueTask DisposeAsync()
    {
        if (disposed) return;
        disposed = true;
        bindings.Dispose();
        if (tray is { } started)
        {
            tray = null;
            await started.DisposeAsync();
        }

        session?.Dispose();
        session = null;
    }

    private async Task StartAsync()
    {
        if (sessionAddress is null) return;
        StatusNotifierTray started;
        try
        {
            session = new DBusConnection(sessionAddress);
            await session.ConnectAsync();
            started = await StatusNotifierTray.StartAsync(
                session,
                LinuxApp.Id,
                IconThemePath,
                Build(TrayInput.From(services.Status)),
                () => services.Platform.Post(showWindow),
                id => services.Platform.Post(() => OnMenu(id)),
                activationToken: token => services.Platform.Post(() => ActivationToken = token));
        }
        catch (Exception error) when (error is DBusExceptionBase or IOException or ObjectDisposedException)
        {
            return;
        }

        if (disposed)
        {
            await started.DisposeAsync();
            return;
        }

        tray = started;
        bindings.OnAny(services.Status, StatusChanged);
        StatusChanged();
    }

    private void StatusChanged()
    {
        if (pending || disposed) return;
        pending = true;
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT_IDLE, Guard.Source(() =>
        {
            pending = false;
            tray?.Update(Build(TrayInput.From(services.Status)));
            return false;
        }));
    }

    public static TrayAction ActionFor(int id, bool canBackUp, bool showsCancelAction) => id switch
    {
        BackUpItem when canBackUp => TrayAction.BackUp,
        CancelItem when showsCancelAction => TrayAction.Cancel,
        OpenItem => TrayAction.Open,
        HelpItem => TrayAction.Help,
        QuitItem => TrayAction.Quit,
        _ => TrayAction.None,
    };

    private void OnMenu(int id)
    {
        var status = services.Status;
        switch (ActionFor(id, status.CanBackUp, status.ShowsCancelAction))
        {
            case TrayAction.BackUp:
                Execute(status.BackUpNowCommand);
                break;
            case TrayAction.Cancel:
                showWindow();
                Execute(status.CancelCommand);
                break;
            case TrayAction.Open:
                showWindow();
                break;
            case TrayAction.Help:
                services.Browser.Open(Links.Help);
                break;
            case TrayAction.Quit:
                requestQuit();
                break;
        }
    }

    private static void Execute(System.Windows.Input.ICommand command)
    {
        if (command.CanExecute(null))
        {
            command.Execute(null);
        }
    }
}
