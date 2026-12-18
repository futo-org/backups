using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Controls;

public sealed partial class S3StorageForm : UserControl
{
    public static readonly DependencyProperty ViewModelProperty =
        DependencyProperty.Register(nameof(ViewModel), typeof(S3StorageFormViewModel), typeof(S3StorageForm), new PropertyMetadata(null));

    public S3StorageForm()
    {
        InitializeComponent();
    }

    public S3StorageFormViewModel ViewModel
    {
        get => (S3StorageFormViewModel)GetValue(ViewModelProperty);
        set => SetValue(ViewModelProperty, value);
    }
}
