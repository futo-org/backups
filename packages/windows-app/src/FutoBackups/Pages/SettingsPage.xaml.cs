using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Navigation;

namespace FutoBackups.Pages;

public sealed partial class SettingsPage : Page
{
    public SettingsPage()
    {
        InitializeComponent();
        SpeedTest.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SpeedTestViewModel.Announcement) && SpeedTest.Announcement.Length > 0) Announce(SpeedTest.Announcement);
        };
    }

    public SettingsViewModel ViewModel { get; } = new(App.Model, App.Updater, App.Dialogs, App.Browser);

    public SpeedTestViewModel SpeedTest { get; } = new(App.Model, App.Dialogs);

    public StatusViewModel Status => App.Status;

    protected override void OnNavigatedTo(NavigationEventArgs e)
    {
        base.OnNavigatedTo(e);
        _ = SpeedTest.RefreshAsync();
    }

    protected override void OnNavigatedFrom(NavigationEventArgs e)
    {
        base.OnNavigatedFrom(e);
        ViewModel.HideRecoveryKey();
    }

    private void Announce(string text) =>
        FrameworkElementAutomationPeer.FromElement(SpeedTestButton)?.RaiseNotificationEvent(AutomationNotificationKind.ActionCompleted, AutomationNotificationProcessing.ImportantMostRecent, text, "SpeedTestResult");
}
