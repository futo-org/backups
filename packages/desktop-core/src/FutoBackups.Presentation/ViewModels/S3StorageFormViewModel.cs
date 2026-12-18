using System.Runtime.CompilerServices;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class S3StorageFormViewModel : ObservableObject
{
    private static readonly string[] DerivedProperties =
        [nameof(IsChecked), nameof(ShowsCheck), nameof(ShowsConfirm), nameof(ShowsReachable), nameof(HasError), nameof(IsIdle), nameof(IsBusy), nameof(Error), nameof(UsesHttp), nameof(OffersInsecureTls)];

    private readonly AppModel model;
    private readonly Action cancel;
    private readonly Action saved;
    private S3StorageDraft? checkedDraft;
    private bool loading;

    public S3StorageFormViewModel(AppModel model, string cancelText, string confirmText, Action cancel, Action saved)
    {
        this.model = model;
        this.cancel = cancel;
        this.saved = saved;
        CancelText = cancelText;
        ConfirmText = confirmText;
        Load();
    }

    public string CancelText { get; }

    public string ConfirmText { get; }

    public string Endpoint
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public string Region
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public string Bucket
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public string Prefix
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public string AccessKeyId
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public string SecretAccessKey
    {
        get;
        set => Edit(ref field, value);
    } = string.Empty;

    public bool InsecureTls
    {
        get;
        set => Edit(ref field, value);
    }

    public bool UsesHttp => S3Storage.IsPlainHttp(Endpoint);

    public bool OffersInsecureTls => !UsesHttp;

    [ObservableProperty]
    public partial string SecretPlaceholder { get; private set; } = string.Empty;

    public bool IsBusy { get; private set; }

    public bool IsIdle => !IsBusy;

    public string? Error { get; private set; }

    public bool HasError => !IsBusy && Error is not null;

    public bool IsChecked => checkedDraft is not null && checkedDraft == Draft;

    public bool ShowsCheck => !IsChecked;

    public bool ShowsConfirm => IsChecked;

    public bool ShowsReachable => !IsBusy && Error is null && IsChecked;

    public static string EndpointPlaceholder => Text.S3EndpointPlaceholder;

    public static string RegionPlaceholder => S3Storage.DefaultRegion;

    private S3StorageDraft Draft => new(Endpoint, Region, Bucket, Prefix, AccessKeyId, SecretAccessKey, InsecureTls);

    public void Load()
    {
        var draft = S3StorageDraft.From(model.Config.S3);
        loading = true;
        Endpoint = draft.Endpoint;
        Region = draft.Region;
        Bucket = draft.Bucket;
        Prefix = draft.Prefix;
        AccessKeyId = draft.AccessKeyId;
        SecretAccessKey = string.Empty;
        InsecureTls = draft.InsecureTls;
        loading = false;
        SecretPlaceholder = model.Config.S3 is not null && model.HasSavedS3Secret ? Text.S3SecretUnchanged : string.Empty;
        checkedDraft = null;
        IsBusy = false;
        Error = null;
        Refresh();
    }

    [RelayCommand]
    private async Task CheckAsync()
    {
        var attempt = Draft;
        IsBusy = true;
        Error = null;
        Refresh();
        var failure = await model.CheckS3StorageAsync(attempt);
        IsBusy = false;
        if (attempt == Draft)
        {
            Error = failure;
            checkedDraft = failure is null ? attempt : null;
        }

        Refresh();
    }

    [RelayCommand]
    private async Task ConfirmAsync()
    {
        IsBusy = true;
        Refresh();
        var failure = await model.UseS3StorageAsync(Draft);
        IsBusy = false;
        if (failure is not null)
        {
            Error = failure;
            checkedDraft = null;
            Refresh();
            return;
        }

        Refresh();
        saved();
    }

    [RelayCommand]
    private void Cancel() => cancel();

    private void Edit<T>(ref T field, T value, [CallerMemberName] string? propertyName = null)
    {
        if (!SetProperty(ref field, value, propertyName) || loading) return;
        checkedDraft = null;
        Error = null;
        Refresh();
    }

    private void Refresh()
    {
        foreach (var name in DerivedProperties)
        {
            OnPropertyChanged(name);
        }
    }
}
