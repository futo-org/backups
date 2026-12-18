using System.ComponentModel;
using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class AppModelInstance : IAsyncDisposable
{
    private readonly ConfigStore store;
    private readonly InstanceServices services;
    private readonly CancellationToken cancellation;
    private readonly CancellationTokenRegistration registration;

    public AppModelInstance(AppModel model, ConfigStore store, InstanceServices services, InstancePlatform platform, CancellationToken cancellation)
    {
        Model = model;
        this.store = store;
        this.services = services;
        this.cancellation = cancellation;
        registration = cancellation.Register(() => platform.Post(model.CancelLogin));
    }

    public AppModel Model { get; }

    public async Task FlushAsync()
    {
        await Model.FlushConfigAsync();
        VerifyConfig();
    }

    internal static bool IsSaved(ConfigStore store, AppConfig config)
    {
        var expected = JsonSerializer.SerializeToUtf8Bytes(config, ConfigStore.JsonOptions.GetTypeInfo<AppConfig>());
        return File.ReadAllBytes(store.FilePath).AsSpan().SequenceEqual(expected);
    }

    private void VerifyConfig()
    {
        if (!IsSaved(store, Model.Config)) throw new InvalidDataException();
        if (!PrivateStorage.CheckFile(store.FilePath)) throw new InvalidDataException();
    }

    public async Task SignInAsync(Action<LoginState.Waiting> waiting)
    {
        cancellation.ThrowIfCancellationRequested();
        if (services.Engine is null) throw CommandFailure.Failed(Text.CliMissingHelpers);
        if (!Model.HasSession)
        {
            void Changed(object? sender, PropertyChangedEventArgs args)
            {
                if (args.PropertyName == nameof(Model.Login) && Model.Login is LoginState.Waiting step) waiting(step);
            }

            Model.PropertyChanged += Changed;
            try
            {
                await Model.StartLoginAsync();
            }
            finally
            {
                Model.PropertyChanged -= Changed;
            }
        }

        cancellation.ThrowIfCancellationRequested();
        if (Model.Login is LoginState.Failed failure && failure.Message == Text.ErrorWrongAccount)
        {
            throw CommandFailure.Input(Text.ErrorWrongAccount);
        }

        if (!Model.HasSession || Model.Login is LoginState.Failed || Model.Account is null)
        {
            throw CommandFailure.Failed(Text.CliLoginFailed);
        }

        await CheckConnectionAsync();
        if (Model.Config.AccountId is null)
        {
            Model.UpdateConfig(config => config with { AccountId = Model.Account.Id });
            await FlushAsync();
        }
    }

    private async Task CheckConnectionAsync()
    {
        var owner = Model.Account;
        var token = services.Account.Secrets.Get(SecretKey.AccessToken);
        if (token is null || owner is null || string.IsNullOrWhiteSpace(owner.ConnectionId) || string.IsNullOrWhiteSpace(owner.Id))
        {
            throw CommandFailure.Failed(Text.CliLoginFailed);
        }

        if (Model.Config.AccountId is { } id && id != owner.Id)
        {
            Model.Logout();
            throw CommandFailure.Input(Text.ErrorWrongAccount);
        }

        var client = await services.Account.ClientAsync(Model.Config.ServerUrl, token, cancellation);
        var repositories = await client.ListRepositoriesAsync(cancellation);
        RefuseUnknownRepositories(repositories, token);
        if (Model.Config.RepositoryId is not null && repositories.Count(repository => repository.ConnectionId == owner.ConnectionId) != 1)
        {
            Model.Logout();
            throw CommandFailure.Failed(Text.CliRepositoryMissing);
        }
    }

    private void RefuseUnknownRepositories(IEnumerable<RemoteRepository> repositories, string? token)
    {
        var connection = Model.Account?.ConnectionId ?? throw CommandFailure.Failed(Text.CliLoginFailed);
        var unknown = repositories.Where(repository => repository.ConnectionId == connection &&
            repository.Id != Model.Config.RepositoryId).ToList();
        if (unknown.Count == 0) return;
        Model.Logout();
        var names = unknown.Select(repository => repository.Name)
            .Where(name => name != token && BackupOptions.ValidName(name)).Take(10);
        var message = string.Format(CultureInfo.CurrentCulture, Text.CliConnectionHasBackups,
            unknown.Count, Verbs.DeviceName);
        throw CommandFailure.Input(string.Join(Environment.NewLine, names.Prepend(message)));
    }

    public async Task CreateAsync(string key)
    {
        cancellation.ThrowIfCancellationRequested();
        if (Model.Config.RepositoryId is not null) throw new InvalidDataException();
        if (services.Account.Secrets.Get(SecretKey.MasterKey) is { } stored)
        {
            if (!RepositoryKeys.Matches(key, stored)) throw CommandFailure.Input(Text.CliDifferentKey);
            if (!await Model.ConfirmRecoveryKeyAsync(key)) throw CommandFailure.Storage(Text.CliStorageFailure);
        }
        else if (await Model.StartNewBackupWithKeyAsync(key) is not null)
        {
            throw CommandFailure.Storage(Text.CliStorageFailure);
        }

        await WaitForSetupAsync();
        if (Model.RecoveryKeyStep is RecoveryKeyStep.ChooseRepository choose)
        {
            RefuseUnknownRepositories(choose.Repositories, services.Account.Secrets.Get(SecretKey.AccessToken));
            await CheckConnectionAsync();
            if (await Model.StartNewBackupAsync(choose.Repositories) is not null) throw CommandFailure.Failed(Text.CliSetupFailed);
            await WaitForSetupAsync();
        }

        await FlushAsync();
        if (!Model.SignedIn || !Model.HasSession || Model.Config.RepositoryId is null) throw CommandFailure.Failed(Text.CliSetupFailed);
    }

    private async Task WaitForSetupAsync()
    {
        while (Model.Login is LoginState.Finishing || Model.SnapshotsLoad == SnapshotsLoad.Loading)
        {
            var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            void Wake(object? sender, PropertyChangedEventArgs args) => changed.TrySetResult();
            Model.PropertyChanged += Wake;
            try
            {
                await changed.Task.WaitAsync(cancellation);
            }
            finally
            {
                Model.PropertyChanged -= Wake;
            }
        }

        cancellation.ThrowIfCancellationRequested();
    }

    public async ValueTask DisposeAsync()
    {
        registration.Dispose();
        await Model.ShutDownAsync();
        VerifyConfig();
        if (!Model.HasSession && services.Account.Secrets.Get(SecretKey.AccessToken) is not null && Model.SessionLoaded)
        {
            throw CommandFailure.Storage(Text.CliStorageFailure);
        }
    }
}
