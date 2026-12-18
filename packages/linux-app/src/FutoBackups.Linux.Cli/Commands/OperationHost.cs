using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class OperationHost(AccountHost host, string version, ITerminal terminal, CommandLine command)
{
    public async Task<OperationReply> RunAsync(CancellationToken cancellation)
    {
        var profile = host.Profile;
        var ui = new SetupTerminal(terminal, command);
        using var held = await ProfileLock.AcquireAsync(profile, command.Value(Verbs.Wait), host.Clock, ui.Waiting, cancellation);
        var state = ProfileState.Load(profile);
        if (state is not { Name: { } name, Config: { } config, Machine: { } machine })
        {
            throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp,
                OperationOutput.Format(Text.CliStatusSetupHint, Verbs.Executable, Verbs.Setup));
        }

        if (command.Value(Verbs.Backup) is { } selected && selected != name)
        {
            throw new CommandFailure(ExitCode.NotFound, Verbs.NotFound, Text.CliBackupNotFound);
        }

        if (config.ServerUrl != AppConfig.ProductionServerUrl && !host.AllowServerSelection) throw CommandFailure.Usage(Text.CliServerDisabled);
        var secrets = profile.OpenSecrets();
        var token = secrets.Get(SecretKey.AccessToken);
        var key = secrets.Get(SecretKey.MasterKey);
        if ((token is not null && string.IsNullOrWhiteSpace(token)) || secrets.Get(SecretKey.PendingKeyRotation) is not null ||
            key is not null && !RepositoryKeys.IsValidMasterKey(key)) throw new InvalidDataException();

        var platform = new InstancePlatform(profile, config.Host, version, host.AllowServerSelection, SynchronizationContext.Current!);
        var services = host.Build(profile, platform, secrets);
        if (services.Engine is null) throw CommandFailure.Failed(Text.CliMissingHelpers);
        var factory = new InstanceFactory(profile, platform, secrets, services);
        await using var instance = await factory.OpenAsync(name, config, cancellation);
        var files = new LocalFiles(profile.Store(name).FilePath, profile.CacheDirectory);
        var operations = new BackupOperations(instance.Model, files, Filter);
        var request = new OperationCommand(terminal, command, profile, host.Clock);
        var reply = await request.ExecuteAsync(operations, cancellation);
        await instance.FlushAsync();
        var updated = machine with
        {
            Throttle = operations.Config.Throttle,
            UploadConnections = operations.Config.UploadConnections,
            ReadConcurrency = operations.Config.ReadConcurrency,
        };
        if (updated != machine) await updated.SaveAsync(profile);
        return reply;

        string Filter(string message) =>
            (token is not null && message.Contains(token, StringComparison.Ordinal)) ||
            (key is not null && message.Contains(key, StringComparison.OrdinalIgnoreCase)) ? Text.CliCommandFailed : message;
    }
}
