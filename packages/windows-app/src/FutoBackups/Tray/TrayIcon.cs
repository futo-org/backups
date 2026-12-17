using System.Globalization;
using System.Runtime.InteropServices;

using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

using H.NotifyIcon;
using H.NotifyIcon.Core;

using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;

using Windows.Graphics;

namespace FutoBackups.Tray;

public sealed class TrayIcon : IDisposable
{
    private readonly TaskbarIcon icon;
    private readonly System.Drawing.Icon image = new(Path.Combine(AppContext.BaseDirectory, "Assets", "AppIcon.ico"));
    private readonly TrayFlyout flyout;
    private readonly MenuFlyoutItem title = new() { IsEnabled = false };
    private readonly MenuFlyoutItem lastBackup = new() { IsEnabled = false };
    private readonly MenuFlyoutItem nextBackup = new() { IsEnabled = false };
    private readonly MenuFlyoutItem backUpOrCancel = new();

    public TrayIcon(Action open, Action quit)
    {
        var openItem = NativeMenuItem(Text.TrayOpen, open);
        var quitItem = NativeMenuItem(Text.TrayQuit, quit);
        var helpItem = NativeMenuItem(Text.CommonAppHelp, () => Platform.FileExplorer.OpenUrl(Links.Help));
        backUpOrCancel.Command = new RelayCommand(() =>
        {
            if (!State.ShowsCancelAction)
            {
                App.Status.BackUpNowCommand.Execute(null);
                return;
            }

            open();
            App.Status.CancelCommand.Execute(null);
        });
        var menu = new MenuFlyout();
        foreach (var item in new MenuFlyoutItemBase[] { title, lastBackup, nextBackup, new MenuFlyoutSeparator(), backUpOrCancel, openItem, helpItem, new MenuFlyoutSeparator(), quitItem })
        {
            menu.Items.Add(item);
        }

        flyout = new TrayFlyout(open, quit);
        var toggleCommand = new XamlUICommand();
        toggleCommand.ExecuteRequested += (_, _) =>
        {
            if (icon?.TrayIcon is { } tray)
            {
                var identifier = new NotifyIconIdentifier
                {
                    Size = (uint)Marshal.SizeOf<NotifyIconIdentifier>(),
                    Window = tray.WindowHandle,
                    Guid = tray.Id,
                };
                if (Shell_NotifyIconGetRect(ref identifier, out var bounds) == 0)
                {
                    flyout.Toggle(new PointInt32((bounds.Left + bounds.Right) / 2, (bounds.Top + bounds.Bottom) / 2));
                    return;
                }
            }

            _ = GetCursorPos(out var cursor);
            flyout.Toggle(cursor);
        };
        icon = new TaskbarIcon
        {
            ContextMenuMode = ContextMenuMode.PopupMenu,
            ContextFlyout = menu,
            LeftClickCommand = toggleCommand,
            NoLeftClickDelay = true,
            Icon = image,
        };
        State.PropertyChanged += (_, _) => Update();
        Update();
        icon.ForceCreate(false);
    }

    private static StatusViewModel State => App.Status;

    public void Dispose()
    {
        flyout.Close();
        icon.Dispose();
        image.Dispose();
    }

    public void ShowNotification(string title, string message) => icon.ShowNotification(title, message, NotificationIcon.Warning);

    public void ClearNotifications() => icon.ClearNotifications();

    private static MenuFlyoutItem NativeMenuItem(string text, Action run) => new() { Text = text, Command = new RelayCommand(run) };

    private void Update()
    {
        var status = State.CompactTitle;
        var hasProgress = State.HasProgress;
        title.Text = hasProgress ? string.Format(CultureInfo.CurrentCulture, Text.TrayStatusProgress, status, State.ProgressText) : status;
        lastBackup.Text = string.Format(CultureInfo.CurrentCulture, Text.TrayLastBackup, State.LastBackupText);
        nextBackup.Text = string.Format(CultureInfo.CurrentCulture, Text.TrayNextBackup, State.NextBackup);
        backUpOrCancel.Text = State.ShowsCancelAction ? State.CancelActionLabel : Text.CommonBackUpNow;
        backUpOrCancel.IsEnabled = State.ShowsCancelAction || State.CanBackUp;
        icon.ToolTipText = hasProgress
            ? string.Format(CultureInfo.CurrentCulture, Text.TrayToolTipProgress, status, State.ProgressText)
            : string.Format(CultureInfo.CurrentCulture, Text.TrayToolTip, status);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NotifyIconIdentifier
    {
        public uint Size;
        public nint Window;
        public uint Id;
        public Guid Guid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Bounds
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("shell32.dll")]
    private static extern int Shell_NotifyIconGetRect(ref NotifyIconIdentifier identifier, out Bounds bounds);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out PointInt32 point);
}
