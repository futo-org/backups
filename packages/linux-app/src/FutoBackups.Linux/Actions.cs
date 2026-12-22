using System.Windows.Input;

using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux;

public sealed class Actions : IDisposable
{
    private readonly Bindings bindings = new();
    private readonly Gio.SimpleAction backUpNow;
    private readonly Gio.SimpleAction cancel;
    private readonly Gio.SimpleAction preferences;
    private readonly Gio.SimpleAction refresh;
    private readonly Gio.SimpleAction find;
    private readonly AppServices services;
    private readonly MainWindow window;

    private Actions(Adw.Application application, MainWindow window, AppServices services, LinuxApp app)
    {
        this.services = services;
        this.window = window;
        Add(application, "open", app.ShowWindow);
        backUpNow = Add(application, "backup-now", () => Execute(services.Status.BackUpNowCommand));
        cancel = Add(application, "cancel", () =>
        {
            app.ShowWindow();
            Execute(services.Status.CancelCommand);
        });
        preferences = Add(application, "preferences", () =>
        {
            app.ShowWindow();
            window.RevealPage(MainWindow.Settings);
        });
        Add(application, "apple-devices", () => _ = Guard.Task(DeviceDashboard.OpenAsync(services)));
        Add(application, "help", () => services.Browser.Open(Links.Help));
        Add(application, "shortcuts", app.ShowShortcuts);
        Add(application, "about", app.ShowAbout);
        Add(application, "quit", app.RequestQuit);
        application.SetAccelsForAction("app.backup-now", ["<Control>b"]);
        application.SetAccelsForAction("app.preferences", ["<Control>comma"]);
        application.SetAccelsForAction("app.help", ["F1"]);
        application.SetAccelsForAction("app.shortcuts", ["<Control>question"]);
        application.SetAccelsForAction("app.quit", ["<Control>q"]);
        application.SetAccelsForAction("window.close", ["<Control>w"]);
        refresh = Add(window.Window, "refresh", () => window.ShownHistory?.Refresh());
        find = Add(window.Window, "find", () => window.ShownHistory?.Find());
        application.SetAccelsForAction("win.refresh", ["F5"]);
        application.SetAccelsForAction("win.find", ["<Control>f"]);
        bindings.Notify(window.Window, "visible-dialog", Refresh);
        bindings.On(services.Status, [nameof(StatusViewModel.CanBackUp), nameof(StatusViewModel.ShowsCancelAction)], Refresh);
        bindings.On(services.Shell, nameof(ShellViewModel.ShowsFlowPage), Refresh);
    }

    public static Actions Register(Adw.Application application, MainWindow window, AppServices services, LinuxApp app) => new(application, window, services, app);

    public void Refresh()
    {
        backUpNow.SetEnabled(services.Status.CanBackUp && window.ShowsMain);
        cancel.SetEnabled(services.Status.ShowsCancelAction);
        preferences.SetEnabled(window.ShowsMain);
        var (canRefresh, canFind) = HistoryEnabled(window.ShownHistory is not null, window.ShownHistory?.CanRefresh == true, window.Window.GetVisibleDialog() is not null);
        refresh.SetEnabled(canRefresh);
        find.SetEnabled(canFind);
    }

    public static (bool Refresh, bool Find) HistoryEnabled(bool showsHistory, bool canRefresh, bool dialogOpen) =>
        (showsHistory && canRefresh && !dialogOpen, showsHistory && !dialogOpen);

    public void Dispose() => bindings.Dispose();

    private Gio.SimpleAction Add(Gio.ActionMap map, string name, Action activate)
    {
        var action = Gio.SimpleAction.New(name, null);
        bindings.Activated(action, _ => activate());
        map.AddAction(action);
        return action;
    }

    private static void Execute(ICommand command)
    {
        if (command.CanExecute(null))
        {
            command.Execute(null);
        }
    }
}
