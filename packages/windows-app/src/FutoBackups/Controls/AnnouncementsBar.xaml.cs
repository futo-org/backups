using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Controls;

public sealed partial class AnnouncementsBar : UserControl
{
    public AnnouncementsBar()
    {
        InitializeComponent();
    }

    public AnnouncementsViewModel ViewModel { get; } = new(App.Model, App.Browser);
}
