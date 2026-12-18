using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Host;

internal static class ProfileLock
{
    public static async Task<InstanceLock> AcquireAsync(Profile profile, string? wait, TimeProvider clock, Action waiting, CancellationToken cancellation)
    {
        PrivateStorage.EnsureDirectory(profile.StateDirectory);
        PrivateStorage.CheckFile(Path.Combine(profile.StateDirectory, InstanceLock.FileName));
        var budget = TimeSpan.FromSeconds(wait is null ? 30 : double.Parse(wait, CultureInfo.InvariantCulture));
        var start = clock.GetTimestamp();
        var announced = false;
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            if (InstanceLock.TryAcquire(profile.StateDirectory) is { } held) return held;
            var left = budget - clock.GetElapsedTime(start);
            if (left <= TimeSpan.Zero) throw new CommandFailure(Output.ExitCode.Busy, Verbs.Busy, Text.CliProfileBusy);
            if (!announced) waiting();
            announced = true;
            await Task.Delay(TimeSpan.FromSeconds(2) < left ? TimeSpan.FromSeconds(2) : left, clock, cancellation);
        }
    }
}
