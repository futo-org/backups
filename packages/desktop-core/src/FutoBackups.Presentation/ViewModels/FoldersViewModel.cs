using System.Globalization;
using System.Windows.Input;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Presentation.ViewModels;

public sealed record ExclusionItem(string Pattern, string Label, ICommand Remove)
{
    public string RemoveLabel => string.Format(CultureInfo.CurrentCulture, Text.FoldersStopExcludingName, Label);
}

public sealed record BundleItem(FolderBundle Bundle, IReadOnlyList<string> Paths)
{
    public string Title => Bundle.Title();

    public string Detail => Bundle.Detail();
}

public sealed partial class FoldersViewModel(AppModel model, IKnownFolders known, IPickers pickers, IDialogs dialogs, IFileReveal files, Func<string, IReadOnlyList<string>, Task<IReadOnlyList<string>>>? backedUpPaths = null) : ModelViewModel(model)
{
    public event Action? PatternAdded;

    public IReadOnlyList<FolderItem> Folders => Model.Config.Folders.Select(path => new FolderItem(path, Model.Desktop.PathStyle)).ToList();

    public IReadOnlyList<ExclusionItem> BuiltInExclusions => Model.Config.Excludes.Where(Model.IsDefaultExclusion).Select(pattern => new ExclusionItem(pattern, Model.ExclusionLabel(pattern), RemoveExclusionCommand)).ToList();

    public IReadOnlyList<BundleItem> FolderBundles { get; } = Core.Onboarding.FolderBundles.All
        .Select(bundle => new BundleItem(bundle, new FolderSelection(known, model.Desktop.PathStyle, bundle).Paths))
        .ToList();

    public bool HasNoFolders => Model.Config.Folders.Count == 0;

    public bool HasNoExclusions => Model.CustomExclusions.Count == 0;

    public bool HasExclusions => !HasNoExclusions;

    public string ExclusionSummary => Format.Count(Model.CustomExclusions.Count, Text.FoldersOneExcludedItem, Text.FoldersExcludedItems);

    public string BuiltInHeader => string.Format(CultureInfo.CurrentCulture, Text.FoldersBuiltInHeader, BuiltInExclusions.Count);

    public bool IsMissingBuiltIns => !Model.HasAllDefaultExclusions;

    [ObservableProperty]
    public partial bool IsBuiltInExpanded { get; private set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasPatternError), nameof(ShowsPatternHint))]
    public partial string? PatternError { get; private set; }

    public bool HasPatternError => PatternError is not null;

    public bool ShowsPatternHint => PatternError is null;

    public string PatternDraft
    {
        get;
        set
        {
            if (SetProperty(ref field, value))
            {
                PatternError = null;
            }
        }
    } = string.Empty;

    public void AddFolders(IEnumerable<string> paths) => Model.AddFolders(paths);

    public void ResetPattern()
    {
        PatternDraft = string.Empty;
        PatternError = null;
    }

    [RelayCommand]
    private async Task AddPatternAsync()
    {
        var draft = PatternDraft;
        var error = await Model.AddExclusionPatternAsync(draft);
        if (draft != PatternDraft) return;
        PatternError = error;
        if (error is null)
        {
            PatternAdded?.Invoke();
        }
    }

    [RelayCommand]
    private async Task AddFolderAsync()
    {
        var paths = await pickers.PickFoldersAsync();
        if (paths.Count > 0)
        {
            Model.AddNormalizedFolders(await Model.NormalizedFoldersAsync(paths));
        }
    }

    [RelayCommand]
    private async Task AddPresetAsync(BundleItem bundle) => Model.AddNormalizedFolders(await Model.NormalizedFoldersAsync(bundle.Paths));

    [RelayCommand]
    private void RemoveFolder(FolderItem folder) => Model.RemoveFolder(folder.Path);

    [RelayCommand]
    private Task ShowInExplorerAsync(FolderItem folder) => files.OpenFolderAsync(folder.Path);

    [RelayCommand]
    private Task ExcludeFolderAsync() => ExcludeAsync(() => pickers.PickFolderAsync());

    [RelayCommand]
    private Task ExcludeFileAsync() => ExcludeAsync(pickers.PickFileAsync);

    private async Task ExcludeAsync(Func<Task<string?>> pick)
    {
        string? path;
        try
        {
            path = await pick();
        }
        catch (Exception error)
        {
            Model.LastError = ErrorMessage.Text(error, Model.Config.ServerDisplayName);
            return;
        }

        if (path is not null)
        {
            Model.AddExcludedPaths(await BackedUpPathsAsync(path));
        }
    }

    [RelayCommand]
    private Task ShowExclusionsAsync() => dialogs.ShowExclusionsAsync();

    private Task<IReadOnlyList<string>> BackedUpPathsAsync(string path) => backedUpPaths?.Invoke(path, Model.Config.Folders) ?? Task.FromResult<IReadOnlyList<string>>([path]);

    [RelayCommand]
    private void RemoveExclusion(string pattern) => Model.RemoveExclusion(pattern);

    [RelayCommand]
    private void RestoreBuiltInExclusions() => Model.RestoreDefaultExclusions();

    [RelayCommand]
    private void ToggleBuiltIns() => IsBuiltInExpanded = !IsBuiltInExpanded;
}
