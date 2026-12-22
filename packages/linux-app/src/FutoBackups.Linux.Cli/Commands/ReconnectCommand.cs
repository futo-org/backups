using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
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
            var device = (await DeviceRepositories.LoadAsync(services.Account, model.Config, cancellation)).FoldersOnly();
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
                if (command.Has(Verbs.SaveKey) || !await ui.AgreeAsync(Text.CliReconnectQuestion, defaultYes: true))
                {
                    model.Logout();
                    var deviceName = await ui.PromptAsync(null, Text.CliOtherDevice, string.Empty, value =>
                        BackupOptions.ValidDevice(value) && !value.Equals(model.Config.Host, StringComparison.OrdinalIgnoreCase)
                            ? value : throw CommandFailure.Usage(Text.CliInvalidDevice));
                    model.UpdateConfig(config => config with { Host = deviceName });
                    await instance.FlushAsync();
                    continue;
                }
            }

            var importing = command.Has(Verbs.ImportKey);
            if (!importing && !ui.Interactive) throw CommandFailure.Input(Text.CliKeyFlagRequired);
            var reconnect = new Reconnect(host.Profile, services, host.Clock, host.Random);
            while (true)
            {
                var key = importing ? await ui.KeyAsync(model, host.Profile)
                    : await ui.EnterKeyAsync(Text.CliReconnectKey, services.Account.Secrets.Get(SecretKey.MasterKey));
                var backups = await reconnect.TryPrepareAsync(model.Config, device, key,
                    config => plan.ExcludeKeyFile(config with { Excludes = plan.Excludes(config.Folders) }), cancellation);
                if (backups is not null) return backups;
                if (importing) throw CommandFailure.Input(Text.ErrorKeyDoesNotOpenBackup);
                terminal.Error.WriteLine(Text.ErrorKeyDoesNotOpenBackup);
            }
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
}
