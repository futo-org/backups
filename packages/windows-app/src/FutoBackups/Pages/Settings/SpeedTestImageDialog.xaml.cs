using FutoBackups.Core.SpeedTests;
using FutoBackups.Platform;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;

namespace FutoBackups.Pages.Settings;

public sealed partial class SpeedTestImageDialog : ContentDialog
{
    public SpeedTestImageDialog(SpeedTestResult result)
    {
        ViewModel = new SpeedTestImageViewModel(App.Model, result, App.Pickers, App.Files);
        InitializeComponent();
        ViewModel.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SpeedTestImageViewModel.Image))
            {
                _ = ShowImageAsync();
            }
        };
        _ = ViewModel.DrawAsync();
    }

    public SpeedTestImageViewModel ViewModel { get; }

    private async Task ShowImageAsync()
    {
        if (ViewModel.Image is not { } png)
        {
            Preview.Source = null;
            return;
        }

        var bitmap = new BitmapImage();
        using var stream = await PngReader.OpenAsync(png);
        await bitmap.SetSourceAsync(stream);
        if (ReferenceEquals(png, ViewModel.Image)) Preview.Source = bitmap;
    }

    private void Primary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args) => DialogHost.ExecuteAndKeepOpen(ViewModel.SaveCommand, args);

    private void Secondary_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args) => DialogHost.ExecuteAndKeepOpen(ViewModel.CopyCommand, args);
}
