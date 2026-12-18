using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class ReconnectCommand(AccountHost host, ITerminal terminal, CommandLine command, SetupTerminal ui)
{
    public async Task<IReadOnlyList<BackupDefinition>?> InspectAsync(AppModelInstance instance, InstanceServices services,
        BackupPlan plan, CancellationToken cancellation)
    {
        var model = instance.Model;
        while (true)
        {
            await instance.SignInAsync(ui.Login, inspect: true);
            var device = await DeviceRepositories.LoadAsync(services.Account, model.Config, cancellation);
            if (device.Connection != model.Account?.ConnectionId) throw CommandFailure.Failed(Text.CliReconnectChanged);
            if (device.Attached.Length == 0)
            {
                if (!command.Has(Verbs.ReconnectExisting)) return null;
                model.Logout();
                throw CommandFailure.Input(Text.CliNoReconnect);
            }

            var names = string.Join(Verbs.NameSeparator, device.Attached.Select(repo => Safe(DeviceRepositories.SafeName(repo, services.Account.Secrets))));
            var occupied = Format(Text.CliDeviceOccupied, names, Verbs.ReconnectExisting, Verbs.ImportKey, Verbs.DeviceName);
            if (!command.Has(Verbs.ReconnectExisting))
            {
                if (!ui.Interactive)
                {
                    model.Logout();
                    throw CommandFailure.Input(occupied);
                }

                terminal.Error.WriteLine(occupied);
                if (command.Has(Verbs.SaveKey) || !await ReconnectRequestedAsync())
                {
                    model.Logout();
                    terminal.Error.Write(Text.CliOtherDevice);
                    var deviceName = (await terminal.ReadAsync(InputKind.Line))?.Trim();
                    if (deviceName is null || !BackupOptions.ValidDevice(deviceName) ||
                        string.Equals(deviceName, model.Config.Host, StringComparison.OrdinalIgnoreCase))
                    {
                        throw CommandFailure.Input(Text.CliInvalidDevice);
                    }

                    model.UpdateConfig(config => config with { Host = deviceName });
                    await instance.FlushAsync();
                    continue;
                }
            }

            string key;
            if (command.Has(Verbs.ImportKey)) key = await ui.KeyAsync(model, host.Profile);
            else
            {
                if (!ui.Interactive) throw CommandFailure.Input(Text.CliKeyFlagRequired);
                key = RepositoryKeys.NormalizedMasterKey(await ui.HiddenAsync(Text.CliReconnectKey))
                    ?? throw CommandFailure.Input(Text.ErrorInvalidRecoveryKey);
            }

            var reconnect = new Reconnect(host.Profile, services, host.Clock, host.Random);
            return await reconnect.PrepareAsync(model.Config, device, key,
                config => plan.ExcludeKeyFile(config with { Excludes = plan.Excludes(config.Folders) }), cancellation);
        }
    }

    public async Task<AccountResult> PublishAsync(IReadOnlyList<BackupDefinition> backups)
    {
        await new LifecycleStorage(host.Profile).PublishAsync(backups);
        terminal.Error.WriteLine(Text.CliReconnectDefaults);
        foreach (var backup in backups.Where(item => item.Config.SchedulePaused))
        {
            terminal.Error.WriteLine(Format(Text.CliReconnectFolders, backup.Name));
        }

        var ignored = command.Flags.Keys.Where(flag => flag is Verbs.Name or Verbs.Folder or Verbs.ScheduleOption ||
            flag == Verbs.Retention && BackupOptions.ParseRetention(command.Value(flag)!) != RetentionPreset.Never).ToArray();
        return new(true, true, backups[0].Name, ignored, [.. backups.Select(item => item.Name)]);
    }

    private async Task<bool> ReconnectRequestedAsync()
    {
        terminal.Error.Write(Text.CliReconnectQuestion);
        var answer = (await terminal.ReadAsync(InputKind.Line))?.Trim() ?? throw CommandFailure.Input(Text.CliInputEnded);
        return answer.Length == 0 || string.Equals(answer, Text.CliYesShort, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(answer, Text.CliYesLong, StringComparison.OrdinalIgnoreCase);
    }
}
