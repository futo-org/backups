using FutoBackups.Core.State;
using FutoBackups.Platform;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Pages.Settings;

public sealed partial class DeleteBackupDialog : ContentDialog
{
    public DeleteBackupDialog(BackupDestination destination)
    {
        ViewModel = new DeleteBackupViewModel(App.Model, App.Browser, destination);
        InitializeComponent();
        ViewModel.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(DeleteBackupViewModel.IsFinished) && ViewModel.IsFinished)
            {
                Hide();
            }
        };
        Closed += (_, _) =>
        {
            App.Model.DismissBackupDeletion();
            ViewModel.Dispose();
        };
    }

    public DeleteBackupViewModel ViewModel { get; }

    private void Primary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args) => DialogHost.ExecuteAndKeepOpen(ViewModel.PrimaryCommand, args);

    private void Secondary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args) => DialogHost.ExecuteAndKeepOpen(ViewModel.SecondaryCommand, args);

    private void Dialog_CloseButtonClick(ContentDialog sender, ContentDialogButtonClickEventArgs args) => ViewModel.Close();
}
