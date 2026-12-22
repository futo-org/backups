using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Presentation;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Presentation;

internal sealed class FakeDialogs : IDialogs
{
    public List<string> Shown { get; } = [];

    public bool Confirms { get; set; } = true;

    public IReadOnlyList<SnapshotEntry>? Browsed { get; set; }

    public List<ConfirmKind> Kinds { get; } = [];

    public TaskCompletionSource<bool>? Answer { get; set; }

    public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal)
    {
        Shown.Add($"confirm {title}");
        Kinds.Add(kind);
        return Answer?.Task ?? Task.FromResult(Confirms);
    }

    public Task ShowWarningsAsync(BackupWarnings warnings) => Show($"warnings {warnings.Total}");

    public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Show($"cloud-only {skip.Count}");

    public Task ShowExclusionsAsync() => Show("exclusions");

    public Task ShowChangeRecoveryKeyAsync() => Show("change-recovery-key");

    public Task ShowLicencesAsync() => Show("licences");

    public Task ShowUnlinkAsync() => Show("unlink");

    public Task ShowDeleteBackupAsync() => Show("delete-backup");

    public Task ShowSpeedTestImageAsync(SpeedTestResult result) => Show($"speed-test-image {result.Id}");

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

    public Queue<IReadOnlyList<string>> FolderBatches { get; } = new();

    public List<string> Requests { get; } = [];

    public Exception? SaveFailure { get; set; }

    public TaskCompletionSource<string?>? SaveChoice { get; init; }

    public Exception? PickFailure { get; set; }

    public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        Requests.Add($"folder {commitText} {startIn}".TrimEnd());
        return PickFailure is { } failure ? Task.FromException<string?>(failure) : Task.FromResult(Results.Dequeue());
    }

    public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        Requests.Add($"folders {commitText} {startIn}".TrimEnd());
        IReadOnlyList<string> picked = FolderBatches.Count > 0 ? FolderBatches.Dequeue() : Results.Dequeue() is { } path ? [path] : [];
        return Task.FromResult(picked);
    }

    public Task<string?> PickFileAsync()
    {
        Requests.Add("file");
        return PickFailure is { } failure ? Task.FromException<string?>(failure) : Task.FromResult(Results.Dequeue());
    }

    public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension)
    {
        Requests.Add($"save {suggestedName} {extension}");
        if (SaveFailure is { } failure) return Task.FromException<string?>(failure);
        return SaveChoice?.Task ?? Task.FromResult(Results.Dequeue());
    }
}

internal sealed class FakeFiles : IFileReveal, IClipboard, IBrowser
{
    public List<string> Calls { get; } = [];

    public bool Copies { get; set; } = true;

    public Exception? CopyError { get; set; }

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

    public bool CopySecret(string text)
    {
        Calls.Add($"copy secret {text}");
        return Copies;
    }

    public Task<bool> CopyImageAsync(byte[] png)
    {
        Calls.Add($"copy image {string.Join(',', png)}");
        return CopyError is { } error ? Task.FromException<bool>(error) : Task.FromResult(Copies);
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

    public bool AutomaticChecksByDefault { get; set; } = true;

    public int Checks { get; private set; }

    public Task CheckNowAsync()
    {
        Checks++;
        return Task.CompletedTask;
    }
}

internal sealed class FakeKeyFiles : IKeyFiles
{
    public Dictionary<string, string> Written { get; } = [];

    public bool Fails { get; set; }

    public Task Gate { get; set; } = Task.CompletedTask;

    public async Task WriteSecretAsync(string path, string text)
    {
        await Gate;
        if (Fails) throw new IOException("disk full");
        Written[path] = text;
    }
}

internal sealed class FakeKeyPrinter : IKeyPrinter
{
    public List<(string Title, IReadOnlyList<string> Lines, string Footer)> Printed { get; } = [];

    public bool Prints { get; set; } = true;

    public bool Throws { get; set; }

    public Task<bool> PrintAsync(string title, IReadOnlyList<string> lines, string footer)
    {
        if (Throws) throw new InvalidOperationException("no printer");
        Printed.Add((title, lines, footer));
        return Task.FromResult(Prints);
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
