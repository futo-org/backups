using System.Text.Json;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class AccountCommand(AccountHost host, string version, ITerminal terminal, CommandLine command)
{
    private readonly SetupTerminal ui = new(terminal, command);
    private readonly Profile profile = host.Profile;

    public int Run(CancellationToken cancellation)
    {
        try
        {
            ui.Result(Dispatcher.Run(() => ExecuteAsync(cancellation)));
            return ExitCode.Done;
        }
        catch (CommandFailure failure)
        {
            return Error(failure);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            return Error(new CommandFailure(ExitCode.Cancelled, Verbs.Cancelled, Text.CliCancelled));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
        {
            return Error(CommandFailure.Storage(Text.CliStorageFailure));
        }
        catch (Exception)
        {
            return Error(CommandFailure.Failed(Text.CliCommandFailed));
        }
    }

    private int Error(CommandFailure failure)
    {
        if (command.Json) JsonRenderer.Error(terminal.Output, failure.Code, failure.Message);
        else terminal.Error.WriteLine(failure.Message);
        return failure.Exit;
    }

    private async Task<AccountResult> ExecuteAsync(CancellationToken cancellation)
    {
        using var held = await ProfileLock.AcquireAsync(profile, command.Value(Verbs.Wait), host.Clock, ui.Waiting, cancellation);
        var state = ProfileState.Load(profile);
        var secrets = profile.OpenSecrets();
        var stored = secrets.Get(SecretKey.MasterKey);
        var token = secrets.Get(SecretKey.AccessToken);
        var signedIn = token is not null;
        if ((signedIn && string.IsNullOrWhiteSpace(token)) || (!signedIn && stored is null && File.Exists(profile.SecretsFile)))
        {
            throw new InvalidDataException();
        }

        if (secrets.Get(SecretKey.PendingKeyRotation) is not null || (stored is not null && !RepositoryKeys.IsValidMasterKey(stored)))
        {
            throw new InvalidDataException();
        }

        var setup = command.Verb == Verbs.Setup;
        var logout = command.Verb == Verbs.Logout;
        if (logout && !signedIn) return new(false, state.Machine is not null, state.Name);
        if (!logout && state.Config?.RecoveryKeyConfirmedAt is not null && stored is null)
        {
            throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliKeyMissing);
        }

        var plan = new BackupPlan(command, profile, host.Clock, ui);
        if (setup && state.Machine is not null)
        {
            return new(signedIn, true, state.Name, plan.Ignored(state.Name!, state.Config!));
        }

        var server = logout ? state.Config?.ServerUrl ?? AppConfig.ProductionServerUrl : Server(state.Config);
        if (setup)
        {
            plan.Validate();
            if (state.Config?.TelemetryConsentedAt is null) ui.Consent();
            if (state.Config?.RepositoryId is null) CheckKeyOptions();
        }

        var device = command.Value(Verbs.DeviceName) ?? state.Config?.Host ?? ui.Prompt(Text.CliDeviceName, host.Device);
        if (!BackupOptions.ValidDevice(device)) throw CommandFailure.Usage(Text.CliInvalidDevice);
        if (state.Config is { } existing && existing.Host != device && (signedIn || existing.RepositoryId is not null))
        {
            throw CommandFailure.Input(Text.CliDeviceFixed);
        }

        var platform = new InstancePlatform(profile, device, version, logout || host.AllowServerSelection, SynchronizationContext.Current!);
        var factory = new InstanceFactory(profile, platform, secrets, host.Build(profile, platform, secrets));
        var config = state.Config ?? AppConfig.Defaults(device, platform.Home, platform.Desktop) with
        {
            ServerUrl = server,
            Schedule = ServerDefaults.SpreadSchedule(host.Random),
        };

        var name = state.Name;
        string? key = null;
        await using (var instance = await factory.OpenAsync(name, config with { Host = device }, cancellation))
        {
            var model = instance.Model;
            if (logout)
            {
                model.Logout();
                return new(false, state.Machine is not null, name);
            }

            if (setup && model.Config.TelemetryConsentedAt is null)
            {
                model.GrantTelemetryConsent();
                await instance.FlushAsync();
            }

            await instance.SignInAsync(ui.Login);
            if (!setup) return new(true, state.Machine is not null, name);
            if (model.Config.RepositoryId is null)
            {
                key = await ui.KeyAsync(model, profile);
                if (stored is not null && !RepositoryKeys.Matches(key, stored)) throw CommandFailure.Input(Text.CliDifferentKey);
                config = model.Config;
                if (name is null) (name, config) = plan.Choose(config);
                model.UpdateConfig(_ => plan.ExcludeKeyFile(config));
            }

            config = model.Config;
        }

        cancellation.ThrowIfCancellationRequested();
        if (name is null) throw new InvalidDataException();
        if (state.Name is null) Directory.Move(profile.SetupDirectory, profile.BackupDirectory(name));
        await using (var instance = await factory.OpenAsync(name, config, cancellation))
        {
            var model = instance.Model;
            await instance.SignInAsync(ui.Login);
            if (key is not null)
            {
                if (command.Value(Verbs.SaveKey) is { } destination)
                {
                    await OwnerOnlyFile.WriteAsync(destination, key + Environment.NewLine, overwrite: false);
                }

                await instance.CreateAsync(key);
            }

            cancellation.ThrowIfCancellationRequested();
            if (await model.RenameRepositoryAsync(name) is not null) throw CommandFailure.Failed(Text.CliRenameFailed);
            var retention = RetentionPresets.Matching(model.Config.SnapshotRetention) ?? throw new InvalidDataException();
            model.FinishOnboarding(model.Config.Folders, retention, backUpNow: false);
            config = model.Config;
        }

        await MachineSettings.From(config).SaveAsync(profile);
        var ignored = state.Name is null ? null : plan.Ignored(name, config)
            .Where(flag => key is null || flag is not (Verbs.ImportKey or Verbs.SaveKey)).ToArray();
        return new(true, true, name, ignored);
    }

    private Uri Server(AppConfig? config)
    {
        var current = config?.ServerUrl ?? AppConfig.ProductionServerUrl;
        if (command.Value(Verbs.ServerOption) is not { } value)
        {
            if (current != AppConfig.ProductionServerUrl && !host.AllowServerSelection) throw CommandFailure.Usage(Text.CliServerDisabled);
            return current;
        }

        if (!host.AllowServerSelection) throw CommandFailure.Usage(Text.CliServerDisabled);
        if (!Uri.TryCreate(value, UriKind.Absolute, out var url) || !BackupOptions.ValidServer(url)) throw CommandFailure.Usage(Text.CliInvalidServer);
        if (config is not null && current != url) throw CommandFailure.Input(Text.CliServerFixed);
        return url;
    }

    private void CheckKeyOptions()
    {
        if (!ui.Interactive && !command.Has(Verbs.ImportKey) && !command.Has(Verbs.SaveKey))
        {
            throw CommandFailure.Input(Text.CliKeyFlagRequired);
        }

        if (command.Value(Verbs.SaveKey) is not { } path) return;
        var full = Path.GetFullPath(path);
        var directory = Path.GetDirectoryName(full);
        if (path == Verbs.StandardInput || path.Any(char.IsControl) || directory is null ||
            NativePath.InFolders(full, [profile.StateDirectory]).Any(candidate =>
                candidate.StartsWith(profile.StateDirectory + Path.DirectorySeparatorChar, StringComparison.Ordinal)))
        {
            throw CommandFailure.Usage(Text.CliInvalidDestination);
        }

        if (!Directory.Exists(directory)) throw CommandFailure.Storage(Text.CliStorageFailure);
        if (Path.Exists(full) || new FileInfo(full).LinkTarget is not null) throw CommandFailure.Storage(Text.CliFileExists);
    }
}
