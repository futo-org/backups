using System.Windows.Input;

using FutoBackups.Linux.Binding;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux;

public sealed class Actions : IDisposable
{
    private readonly Bindings bindings = new();
    private readonly Gio.SimpleAction backUpNow;
    private readonly Gio.SimpleAction cancel;
    private readonly Gio.SimpleAction preferences;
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
        bindings.On(services.Status, [nameof(StatusViewModel.CanBackUp), nameof(StatusViewModel.ShowsCancelAction)], Refresh);
        bindings.On(services.Shell, nameof(ShellViewModel.ShowsFlowPage), Refresh);
    }

    public static Actions Register(Adw.Application application, MainWindow window, AppServices services, LinuxApp app) => new(application, window, services, app);

    public void Refresh()
    {
        backUpNow.SetEnabled(services.Status.CanBackUp && window.ShowsMain);
        cancel.SetEnabled(services.Status.ShowsCancelAction);
        preferences.SetEnabled(window.ShowsMain);
    }

    public void Dispose() => bindings.Dispose();

    private Gio.SimpleAction Add(Adw.Application application, string name, Action activate)
    {
        var action = Gio.SimpleAction.New(name, null);
        bindings.Activated(action, _ => activate());
        application.AddAction(action);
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
