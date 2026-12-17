using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Models;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed partial class LinuxUpdater(AppModel model) : ObservableObject, IUpdater
{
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
}
