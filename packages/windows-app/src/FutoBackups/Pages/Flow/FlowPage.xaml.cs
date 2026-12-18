using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;

namespace FutoBackups.Pages.Flow;

public sealed partial class FlowPage : Page
{
    public FlowPage()
    {
        InitializeComponent();
    }

    public FlowViewModel Flow { get; } = new(App.Model, App.KnownFolders, App.Pickers, App.Dialogs, App.Files, App.Browser, App.Updater, App.Shell);

    private void Escape_Invoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args) => args.Handled = Flow.GoBack();
}
