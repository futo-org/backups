using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed partial class LinuxUpdater : ObservableObject, IUpdater
{
    public const string Later = "later";
    public const string Open = "open";

    private static readonly TimeSpan BackgroundInterval = TimeSpan.FromHours(24);

    private readonly AppModel model;
    private readonly Func<CancellationToken, Task<PackageVersion>>? newest;
    private readonly AlertPresenter alert;
    private readonly Action openSoftware;
    private readonly Func<bool> windowShown;
    private DateTimeOffset? lastCheck;

    public LinuxUpdater(AppModel model, Func<CancellationToken, Task<PackageVersion>>? newest = null, AlertPresenter? alert = null, Action? openSoftware = null, Func<bool>? windowShown = null)
    {
        this.model = model;
        this.newest = newest;
        this.alert = alert ?? ((_, _, _, _, close) => Task.FromResult(close));
        this.openSoftware = openSoftware ?? (() => { });
        this.windowShown = windowShown ?? (() => true);
        IsAvailable = newest is not null;
    }

    [ObservableProperty]
    public partial bool IsAvailable { get; set; }

    public bool AutomaticChecksByDefault => false;

    [ObservableProperty]
    public partial bool IsChecking { get; private set; }

    [ObservableProperty]
    public partial string? ReadyVersion { get; set; }

    public async Task CheckNowAsync()
    {
        if (newest is null || IsChecking) return;
        var (newer, failure) = await CheckAsync(newest, DateTimeOffset.Now);
        if (!windowShown()) return;
        if (failure is not null)
        {
            await alert(Text.UpdatesFailedTitle, Format(Text.UpdatesFailedBody, failure), [new(Alerts.Close, Text.CommonDone)], Alerts.Close, Alerts.Close);
        }
        else if (newer is not null)
        {
            var answer = await alert(
                Text.UpdatesReadyTitle,
                Format(Text.UpdatesReadyBody, newer),
                [new(Later, Text.UpdatesLater), new(Open, Text.UpdatesRestartNow, Adw.ResponseAppearance.Suggested)],
                Open,
                Later);
            if (answer == Open)
            {
                OpenSoftware();
            }
        }
        else
        {
            await alert(Text.UpdatesUpToDateTitle, Format(Text.UpdatesUpToDateBody, model.AppVersion), [new(Alerts.Close, Text.CommonDone)], Alerts.Close, Alerts.Close);
        }
    }

    public void MaybeCheckInBackground(DateTimeOffset now)
    {
        if (newest is null || !model.AllowsBackgroundUpdateChecks || !IsAvailable || IsChecking || (lastCheck is { } last && now - last < BackgroundInterval)) return;
        _ = Guard.Task(CheckAsync(newest, now));
    }

    public void OpenSoftware() => openSoftware();

    private static string Format(string format, string value) => string.Format(CultureInfo.CurrentCulture, format, value);

    private async Task<(string? Newer, string? Failure)> CheckAsync(Func<CancellationToken, Task<PackageVersion>> read, DateTimeOffset now)
    {
        lastCheck = now;
        IsChecking = true;
        try
        {
            if (!PackageVersion.TryParseApp(model.AppVersion, out var running)) throw new UpdateFeedException($"version {model.AppVersion} of this build cannot be compared");
            var listed = await read(CancellationToken.None);
            var newer = (listed with { Epoch = 0 }) > running ? listed.Upstream : null;
            ReadyVersion = newer;
            return (newer, null);
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException or UnauthorizedAccessException or UpdateFeedException)
        {
            Log.Warn($"could not check for updates: {error.Message}");
            return (null, error.Message.TrimEnd('.', ' '));
        }
        finally
        {
            IsChecking = false;
        }
    }
}
