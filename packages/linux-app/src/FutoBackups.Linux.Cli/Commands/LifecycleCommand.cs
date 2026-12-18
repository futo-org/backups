using System.Text.Json;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class LifecycleCommand(AccountHost host, string version, ITerminal terminal, CommandLine command)
{
    private readonly SetupTerminal ui = new(terminal, command);
    private readonly OperationOutput output = new(terminal, command.Json);

    public async Task<OperationReply> RunAsync(CancellationToken cancellation)
    {
        var profile = host.Profile;
        using var held = await ProfileLock.AcquireAsync(profile, command.Value(Verbs.Wait), host.Clock, ui.Waiting, cancellation);
        var state = ProfileState.Load(profile);
        var unlink = command.Verb == Verbs.Unlink;
        var target = unlink ? null : state.Select(command.Arguments[1]);
        if (state.Config is not { } config) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliSetupFirst);
        if (!config.IsProductionServer && !host.AllowServerSelection) throw CommandFailure.Usage(Text.CliServerDisabled);
        if (unlink) ConfirmUnlink();
        var secrets = profile.OpenSecrets();
        if (secrets.Get(SecretKey.PendingKeyRotation) is not null) throw new InvalidDataException();
        if (!unlink && (config.RecoveryKeyConfirmedAt is null || secrets.Get(SecretKey.MasterKey) is not { } key ||
            !RepositoryKeys.IsValidMasterKey(key))) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliKeyMissing);

        var platform = new InstancePlatform(profile, config.Host, version, host.AllowServerSelection, SynchronizationContext.Current!);
        var services = host.Build(profile, platform, secrets);
        var lifecycle = new BackupLifecycle(profile, state, services.Account, version, host.Clock);
        if (target is null)
        {
            if (state.Machine is not null)
            {
                var backups = new NamedBackups(profile, state, platform, secrets, services);
                await using var set = backups.CreateSet(null, scheduled: false);
                await set.StartAsync(cancellation);
                await set.ShutDownAsync(interrupted: false);
            }

            await lifecycle.UnlinkAsync(cancellation);
            return output.Result(new LifecycleResult(null, true, false), CliJsonContext.Default.Lifecycle, [Text.CliUnlinked]);
        }

        if (command.Arguments is [Verbs.Rename, _, var name])
        {
            await lifecycle.RenameAsync(target, name, cancellation);
            return output.Result(new LifecycleResult(name), CliJsonContext.Default.Lifecycle, [Format(Text.CliRenamed, target.Name, name)]);
        }

        var keep = command.Has(Verbs.KeepRemote);
        var remaining = await lifecycle.RemoveAsync(target, keep, url => ConfirmDeletion(target.Name, url, secrets), cancellation);
        var names = remaining.Select(repo => Safe(DeviceRepositories.SafeName(repo, secrets))).ToArray();
        var lines = new List<string> { Format(keep ? Text.CliDetached : Text.CliRemoved, target.Name) };
        if (names.Length > 0) lines.Add(Format(Text.CliOtherRepositories, string.Join(Verbs.NameSeparator, names)));
        var linked = keep || names.Length > 0 || state.Backups.Count > 1;
        return output.Result(new LifecycleResult(target.Name, keep, linked, names), CliJsonContext.Default.Lifecycle, lines,
            names.Length > 0 ? ExitCode.Warnings : ExitCode.Done);
    }

    private void ConfirmUnlink()
    {
        if (command.Has(Verbs.Yes) || (ui.Interactive && ui.Agree(Text.CliUnlinkConfirm))) return;
        throw CommandFailure.Input(Format(Text.CliUnlinkDeclined, Verbs.Yes));
    }

    private void ConfirmDeletion(string name, Uri url, ISecretStore secrets)
    {
        if (!url.IsAbsoluteUri || url.UserInfo.Length != 0 ||
            DeviceRepositories.ContainsSecret(Uri.UnescapeDataString(url.AbsoluteUri), secrets) ||
            (url.Scheme != Uri.UriSchemeHttps && !(url.IsLoopback && url.Scheme == Uri.UriSchemeHttp)))
        {
            throw CommandFailure.Failed(Text.CliCommandFailed);
        }

        terminal.Error.WriteLine(Format(Text.CliConfirmDeletionInBrowser, name, url.AbsoluteUri));
        if (!command.Json) return;
        var request = new DeletionEvent(Verbs.ConfirmInBrowser, name, url);
        terminal.Output.WriteLine(JsonSerializer.Serialize(request, CliJsonContext.Default.DeletionEvent));
        terminal.Output.Flush();
    }
}
