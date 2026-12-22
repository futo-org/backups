using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class RepositoryDeletion(IAccountService account, DeviceRepositories device, AppConfig config,
    RemoteRepository target, bool last, Action checkLocalTarget) : IAccountApi
{
    private bool ticketPresented;
    private DeviceRepositories? verified;

    public async Task<IReadOnlyList<RemoteRepository>> RunAsync(Action<Uri> confirm, string version, TimeProvider clock,
        CancellationToken cancellation)
    {
        var deletion = new BackupDeletion(this, url =>
        {
            confirm(url);
            return Task.CompletedTask;
        }, null, version, (interval, token) => Task.Delay(interval, clock, token));
        try
        {
            var result = await deletion.RunAsync(target.Id, OnStepAsync, cancellation);
            if (verified is null) throw CommandFailure.Failed(Text.CliDeletionUnverified);
            if (!last) return [];
            return result is BackupDeletionResult.ConnectionKeepsRepositories kept ? kept.Repositories : verified.Attached;
        }
        catch (BackupDeletionException error) when (error.Error == BackupDeletionError.TimedOut)
        {
            throw CommandFailure.Failed(Text.ErrorDeleteTimedOut);
        }
        catch (Exception) when (verified is not null && last)
        {
            throw CommandFailure.Failed(string.Format(CultureInfo.CurrentCulture, Text.CliAfterDeletion, Verbs.KeepRemote));
        }
    }

    private async Task OnStepAsync(BackupDeletionStep step)
    {
        if (step is BackupDeletionStep.ConfirmingInBrowser)
        {
            ticketPresented = true;
            return;
        }

        if (step is not BackupDeletionStep.RemovingThisPc || !ticketPresented)
        {
            throw CommandFailure.Failed(Text.CliDeletionUnverified);
        }

        checkLocalTarget();
        var current = await DeviceRepositories.LoadAsync(account, config, CancellationToken.None);
        if (current.Connection != device.Connection || current.RepositoryIds.Contains(target.Id))
        {
            throw CommandFailure.Failed(Text.CliDeletionUnverified);
        }

        if (last && current.Attached.Length == 0 && device.Attached.Length != 1)
        {
            throw CommandFailure.Failed(Text.CliDeletionUnverified);
        }

        verified = current;
    }

    public async Task<AuthInfo> MeAsync(CancellationToken cancellation)
    {
        var owner = await device.Api.MeAsync(cancellation);
        if (owner.Id != config.AccountId || owner.ConnectionId != device.Connection) throw CommandFailure.Failed(Text.CliLifecycleMismatch);
        return owner;
    }

    public async Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation)
    {
        var repositories = await device.Api.ListRepositoriesAsync(cancellation);
        if (!ticketPresented && (repositories.SingleOrDefault(repo => repo.Id == target.Id) is not { } selected ||
            selected.ConnectionId != device.Connection || selected.ConnectionType != target.ConnectionType))
        {
            throw CommandFailure.Failed(Text.CliLifecycleMismatch);
        }

        return repositories;
    }

    public Task<Uri> CreateTicketAsync(string action, string repositoryId, CancellationToken cancellation) =>
        action == TicketActions.DeleteRepository && repositoryId == target.Id
            ? device.Api.CreateTicketAsync(action, repositoryId, cancellation) : throw new InvalidDataException();

    public Task DeleteConnectionAsync(string id, CancellationToken cancellation)
    {
        if (verified is null || id != device.Connection) throw new InvalidDataException();
        return last && verified.Attached.Length == 0 ? device.Api.DeleteConnectionAsync(id, cancellation) : Task.CompletedTask;
    }

    public Task LogoutAsync(CancellationToken cancellation) => throw new NotSupportedException();
    public Task<RemoteRepository> UpdateRepositoryAsync(string repositoryId, string? name, bool? worm, CancellationToken cancellation) =>
        throw new NotSupportedException();
    public Task SubmitStructuredLogAsync(StructuredLog log, CancellationToken cancellation) => throw new NotSupportedException();
    public Task<SupportSession> CreateSupportSessionAsync(string jobId, string jobName, bool includesPaths, string clientVersion,
        CancellationToken cancellation) => throw new NotSupportedException();
    public Task<SupportSession> RefreshSupportSessionAsync(string sessionId, CancellationToken cancellation) => throw new NotSupportedException();
    public Task<int> SendSupportBatchAsync(Uri url, string token, byte[] gzippedLines, int sequence, int droppedLines, bool final,
        CancellationToken cancellation) => throw new NotSupportedException();
    public Task<IReadOnlyList<Announcement>> ListAnnouncementsAsync(CancellationToken cancellation) => throw new NotSupportedException();
    public Task<IReadOnlyList<SpeedTestResult>> ListSpeedTestsAsync(CancellationToken cancellation) => throw new NotSupportedException();
}
