using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Presentation;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Presentation;

internal sealed class FakeDialogs : IDialogs
{
    public List<string> Shown { get; } = [];

    public bool Confirms { get; set; } = true;

    public IReadOnlyList<SnapshotEntry>? Browsed { get; set; }

    public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel)
    {
        Shown.Add($"confirm {title}");
        return Task.FromResult(Confirms);
    }

    public Task ShowWarningsAsync(BackupWarnings warnings) => Show($"warnings {warnings.Total}");

    public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Show($"cloud-only {skip.Count}");

    public Task ShowExclusionsAsync() => Show("exclusions");

    public Task ShowChangeRecoveryKeyAsync() => Show("change-recovery-key");

    public Task ShowLicencesAsync() => Show("licences");

    public Task ShowUnlinkAsync() => Show("unlink");

    public Task ShowDeleteBackupAsync() => Show("delete-backup");

    public Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot)
    {
        Shown.Add($"browse {snapshot.Id}");
        return Task.FromResult(Browsed);
    }

    private Task Show(string dialog)
    {
        Shown.Add(dialog);
        return Task.CompletedTask;
    }
}

internal sealed class FakePickers : IPickers
{
    public Queue<string?> Results { get; } = new();

    public List<string> Requests { get; } = [];

    public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        Requests.Add($"folder {commitText} {startIn}".TrimEnd());
        return Task.FromResult(Results.Dequeue());
    }

    public Task<string?> PickFileAsync()
    {
        Requests.Add("file");
        return Task.FromResult(Results.Dequeue());
    }

    public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension)
    {
        Requests.Add($"save {suggestedName} {extension}");
        return Task.FromResult(Results.Dequeue());
    }
}

internal sealed class FakeFiles : IFileReveal, IClipboard, IBrowser
{
    public List<string> Calls { get; } = [];

    public bool Copies { get; set; } = true;

    public Task OpenFolderAsync(string folder)
    {
        Calls.Add($"open {folder}");
        return Task.CompletedTask;
    }

    public Task RevealAsync(string path)
    {
        Calls.Add($"reveal {path}");
        return Task.CompletedTask;
    }

    public bool Copy(string text)
    {
        Calls.Add($"copy {text}");
        return Copies;
    }

    public void Open(Uri url) => Calls.Add($"browse {url}");
}

internal sealed partial class FakeUpdater : ObservableObject, IUpdater
{
    [ObservableProperty]
    public partial bool IsAvailable { get; set; } = true;

    [ObservableProperty]
    public partial bool IsChecking { get; set; }

    [ObservableProperty]
    public partial string? ReadyVersion { get; set; }

    public int Checks { get; private set; }

    public Task CheckNowAsync()
    {
        Checks++;
        return Task.CompletedTask;
    }
}

internal sealed class FakeShell : IAppShell
{
    public List<string> Calls { get; } = [];

    public void ShowFolders() => Calls.Add("folders");

    public void Quit() => Calls.Add("quit");
}

internal sealed class FakeKnownFolders(string home, PathStyle style) : IKnownFolders
{
    public string Home => home;

    public string PathOf(StandardFolder folder) => style.Combine(home, folder.ToString());
}
