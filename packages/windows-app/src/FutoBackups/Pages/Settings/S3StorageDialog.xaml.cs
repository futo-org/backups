using FutoBackups.Core.Strings;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Pages.Settings;

public sealed partial class S3StorageDialog : ContentDialog
{
    public S3StorageDialog()
    {
        ViewModel = new S3StorageFormViewModel(App.Model, Text.CommonCancel, Text.CommonSave, Hide, Hide);
        InitializeComponent();
    }

    public S3StorageFormViewModel ViewModel { get; }
}
