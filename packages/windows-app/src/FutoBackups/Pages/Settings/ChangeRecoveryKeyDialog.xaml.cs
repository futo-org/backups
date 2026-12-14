using FutoBackups.Platform;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Pages.Settings;

public sealed partial class ChangeRecoveryKeyDialog : ContentDialog
{
    public ChangeRecoveryKeyDialog()
    {
        ViewModel = new ChangeRecoveryKeyViewModel(App.Model);
        InitializeComponent();
    }

    public ChangeRecoveryKeyViewModel ViewModel { get; }

    private void Primary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args)
    {
        if (ViewModel.IsFinished) return;
        DialogHost.ExecuteAndKeepOpen(ViewModel.PrimaryCommand, args);
    }

    private void Secondary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args) => DialogHost.ExecuteAndKeepOpen(ViewModel.ViewAgainCommand, args);

    private void Dialog_Closing(ContentDialog sender, ContentDialogClosingEventArgs args) => args.Cancel = ViewModel.IsApplying;
}
