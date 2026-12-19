using FutoBackups.Core.State;
using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record AccountHost(Profile Profile, string Device, bool AllowServerSelection, Random Random, TimeProvider Clock,
    Func<Profile, InstancePlatform, LinuxSecretStore, InstanceServices> Build, Func<MachineState>? StatusProbe = null);
