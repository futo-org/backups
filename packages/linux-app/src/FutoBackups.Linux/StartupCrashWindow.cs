using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;

namespace FutoBackups.Linux;

public sealed class StartupCrashWindow : IDisposable
{
    private readonly Bindings bindings;

    private StartupCrashWindow(Adw.Application application, Exception error)
    {
        Window = Adw.ApplicationWindow.New(application);
        Window.SetTitle(Text.CommonAppName);
        Window.SetDefaultSize(560, 480);
        Window.SetSizeRequest(360, 294);
        bindings = new Bindings(Window);
        var host = new WindowHost { Window = Window };
        var browser = new GtkBrowser(application, host);
        var clipboard = new GdkClipboard();

        var message = Gtk.Label.New(error.Message);
        message.AddCssClass("dim-label");
        message.SetWrap(true);
        message.SetWrapMode(Pango.WrapMode.WordChar);
        message.SetSelectable(true);
        message.SetJustify(Gtk.Justification.Center);
        message.SetMaxWidthChars(50);
        var copy = Pill(Text.CommonCopy);
        var help = Pill(Text.CommonAppHelp);
        var quit = Pill(Text.FlowQuit);
        quit.AddCssClass("suggested-action");
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        box.Append(message);
        box.Append(copy);
        box.Append(help);
        box.Append(quit);

        var page = Adw.StatusPage.New();
        page.SetIconName(LinuxIcons.Error[0]);
        page.SetTitle(Text.FlowCouldNotStartTitle);
        page.SetDescription(Markup.Plain(Text.StartupCrashHint));
        page.SetChild(box);
        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(page);
        Window.SetContent(view);
        Window.SetDefaultWidget(quit);
        Window.SetFocus(quit);

        bindings.Clicked(copy, () => copy.SetLabel(clipboard.Copy(error.ToString()) ? Text.CommonCopied : Text.CommonCopyFailed));
        bindings.Clicked(help, () => browser.Open(Links.Help));
        bindings.Clicked(quit, application.Quit);
        Window.OnCloseRequest += (_, _) =>
        {
            application.Quit();
            return false;
        };
    }

    public Adw.ApplicationWindow Window { get; }

    public static StartupCrashWindow Show(Adw.Application application, Exception error)
    {
        var crash = new StartupCrashWindow(application, error);
        crash.Window.Present();
        return crash;
    }

    public void Dispose() => bindings.Dispose();

    private static Gtk.Button Pill(string label)
    {
        var button = Gtk.Button.NewWithLabel(label);
        button.AddCssClass("pill");
        button.SetHalign(Gtk.Align.Center);
        return button;
    }
}
