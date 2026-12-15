using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Models;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed partial class LinuxUpdater(AppModel model, Func<Gtk.Window?>? parent = null, IBrowser? browser = null) : ObservableObject, IUpdater
{
    public const string Software = "appstream:" + LinuxApp.Id;
    public static readonly Uri InstallHelp = new(Links.Help, "/getting-started/linux");

    private static readonly TimeSpan BackgroundInterval = TimeSpan.FromHours(24);

    private DateTimeOffset? lastCheck;

    public bool IsAvailable { get; set; }

    public bool AutomaticChecksByDefault => false;

    [ObservableProperty]
    public partial bool IsChecking { get; private set; }

    [ObservableProperty]
    public partial string? ReadyVersion { get; set; }

    public Task CheckNowAsync() => Task.CompletedTask;

    public void MaybeCheckInBackground(DateTimeOffset now)
    {
        if (!model.AllowsBackgroundUpdateChecks || !IsAvailable || (lastCheck is { } last && now - last < BackgroundInterval)) return;
        lastCheck = now;
    }

    public void OpenSoftware() => _ = Guard.Task(OpenSoftwareAsync());

    private async Task OpenSoftwareAsync()
    {
        try
        {
            await Gtk.UriLauncher.New(Software).LaunchAsync(parent?.Invoke());
        }
        catch (GLib.GException error)
        {
            if (!error.Matches(Gtk.DialogError.Dismissed) && !error.Matches(Gtk.DialogError.Cancelled))
            {
                Log.Warn("could not open the software centre");
                browser?.Open(InstallHelp);
            }
        }
    }
}
