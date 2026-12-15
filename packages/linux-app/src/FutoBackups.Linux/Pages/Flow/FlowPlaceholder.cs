using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class FlowPlaceholder : IDisposable
{
    private readonly StartupFailureCard failure;

    public FlowPlaceholder(StartupFailureViewModel failureViewModel, ICommand retryStart)
    {
        failure = new StartupFailureCard(failureViewModel, 600, retryStart);
        var header = Adw.HeaderBar.New();
        header.SetShowTitle(false);
        header.PackEnd(PrimaryMenu.Button(PrimaryMenu.ForFlow()));
        var status = Adw.StatusPage.New();
        status.SetIconName(LinuxIcons.App);
        status.SetTitle(Text.CommonAppName);
        status.SetVexpand(true);
        var view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.AddTopBar(failure.Root);
        view.SetContent(status);
        Root = view;
    }

    public Gtk.Widget Root { get; }

    public void Dispose() => failure.Dispose();
}
