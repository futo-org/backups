using FutoBackups.Controls;
using FutoBackups.Core.Models;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Pages;
using FutoBackups.Pages.Flow;
using FutoBackups.Pages.Settings;
using FutoBackups.Presentation.ViewModels;

using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

using Windows.Graphics;

namespace FutoBackups;

public sealed partial class MainWindow : Window
{
    private static readonly Dictionary<string, Type> Pages = new()
    {
        ["overview"] = typeof(OverviewPage),
        ["folders"] = typeof(FoldersPage),
        ["history"] = typeof(HistoryPage),
        ["settings"] = typeof(SettingsPage),
    };

    private readonly List<Page> shownPages = [];
    private bool quitting;
    private ContentDialog? signInDialog;

    public MainWindow()
    {
        InitializeComponent();
        Title = Text.CommonAppName;
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);
        TextFocus.ReleaseWhenPressedOutside(Root);
        AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        AppWindow.SetIcon(Path.Combine(AppContext.BaseDirectory, "Assets", "AppIcon.ico"));
        Platform.TaskbarIdentity.Apply(WinRT.Interop.WindowNative.GetWindowHandle(this), Text.CommonAppName);
        AppWindow.Resize(new SizeInt32(1180, 820));
        if (AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth = 860;
            presenter.PreferredMinimumHeight = 600;
        }

        FlowFrame.Navigate(typeof(FlowPage));
        AppWindow.Closing += (_, args) =>
        {
            if (quitting) return;
            args.Cancel = true;
            HideRecoveryKey();
            AppWindow.Hide();
        };
        Activated += (_, args) =>
        {
            if (args.WindowActivationState == WindowActivationState.Deactivated && ContentFrame.Content is SettingsPage settings)
            {
                settings.ViewModel.HideRecoveryKeyOnDeactivate();
            }
        };
        Shell.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(ShellViewModel.WaitingLogin))
            {
                ShowSignInWhenWaiting();
            }
            else if (args.PropertyName == nameof(ShellViewModel.IsInMain))
            {
                if (!Shell.IsInMain)
                {
                    ForgetPages();
                }

                SelectFirstPageWhenShown();
            }
        };
        Platform.DialogHost.Closed += ShowSignInWhenWaiting;
        SelectFirstPageWhenShown();
        ShowSignInWhenWaiting();
    }

    public ShellViewModel Shell { get; } = new(App.Model);

    public StatusViewModel Status => App.Status;

    public SettingsViewModel Account { get; } = new(App.Model, App.Updater, App.Dialogs, App.Browser);

    private void HideRecoveryKey()
    {
        if (ContentFrame.Content is SettingsPage settings)
        {
            settings.ViewModel.HideRecoveryKey();
        }
    }

    private void ShowSignInWhenWaiting()
    {
        if (Shell.WaitingLogin is null)
        {
            signInDialog?.Hide();
            return;
        }

        if (signInDialog is null && !Platform.DialogHost.IsOpen)
        {
            _ = ShowSignInAsync(Shell.WaitingLogin);
        }
    }

    private async Task ShowSignInAsync(LoginState.Waiting login)
    {
        signInDialog = new SignInDialog(login);
        var result = await Platform.DialogHost.ShowAsync(signInDialog);
        signInDialog = null;
        if (result == ContentDialogResult.None)
        {
            Shell.CancelLoginCommand.Execute(null);
        }
    }

    private void ForgetPages()
    {
        foreach (var page in shownPages)
        {
            IDisposable[] models = page switch
            {
                OverviewPage overview => [overview.ViewModel],
                FoldersPage folders => [folders.ViewModel],
                HistoryPage history => [history.ViewModel],
                SettingsPage settings => [settings.ViewModel, settings.SpeedTest],
                _ => [],
            };
            foreach (var model in models)
            {
                model.Dispose();
            }
        }

        shownPages.Clear();
        var cacheSize = ContentFrame.CacheSize;
        Navigation.SelectedItem = null;
        ContentFrame.Content = null;
        ContentFrame.CacheSize = 0;
        ContentFrame.CacheSize = cacheSize;
    }

    private void SelectFirstPageWhenShown()
    {
        if (Shell.IsInMain && Navigation.SelectedItem is null)
        {
            Navigation.SelectedItem = Navigation.MenuItems[0];
        }
    }

    public void ShowFromTray()
    {
        AppWindow.Show();
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } presenter)
        {
            presenter.Restore();
        }

        Activate();
    }

    public void Quit()
    {
        quitting = true;
        Close();
    }

    public void ShowPage(string tag)
    {
        Navigation.SelectedItem = Navigation.MenuItems.OfType<NavigationViewItem>().First(item => (string)item.Tag == tag);
    }

    private void Navigation_SelectionChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (args.SelectedItem is NavigationViewItem { Tag: string tag })
        {
            ContentFrame.Navigate(Pages[tag]);
            if (ContentFrame.Content is Page page && !shownPages.Contains(page))
            {
                shownPages.Add(page);
            }
        }
    }
}
