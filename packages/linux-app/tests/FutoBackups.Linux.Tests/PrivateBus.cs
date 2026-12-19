using System.Diagnostics;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class PrivateBus : IAsyncDisposable
{
    private const string Daemon = "/usr/bin/dbus-daemon";

    private readonly Process process;

    private PrivateBus(Process process, string directory, string address)
    {
        this.process = process;
        Directory = directory;
        Address = address;
    }

    public string Directory { get; }

    public string Address { get; }

    public static bool IsAvailable => File.Exists(Daemon);

    public static Task<PrivateBus> StartAsync() => StartAsync($"unix:abstract=futo-backups-tests-{Guid.NewGuid():N}", Path.GetTempPath());

    public static Task<PrivateBus> StartAsync(int matchRulesPerConnection) => StartAsync($"unix:abstract=futo-backups-tests-{Guid.NewGuid():N}", Path.GetTempPath(), $"<limit name=\"max_match_rules_per_connection\">{matchRulesPerConnection}</limit>");

    public static async Task<PrivateBus> StartAsync(string listen, string root, string limits = "")
    {
        var directory = System.IO.Directory.CreateDirectory(Path.Combine(root, $"futo-bus-{Guid.NewGuid():N}")).FullName;
        Process? process = null;
        try
        {
            var config = Path.Combine(directory, "bus.conf");
            await File.WriteAllTextAsync(config, $"""
                <!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
                <busconfig>
                  <type>session</type>
                  <listen>{listen}</listen>
                  {limits}
                  <policy context="default">
                    <allow send_destination="*" eavesdrop="true"/>
                    <allow eavesdrop="true"/>
                    <allow own="*"/>
                  </policy>
                </busconfig>
                """);
            var start = new ProcessStartInfo(Daemon) { RedirectStandardOutput = true, UseShellExecute = false };
            foreach (var argument in new[] { $"--config-file={config}", "--nofork", "--print-address" })
            {
                start.ArgumentList.Add(argument);
            }

            process = Process.Start(start) ?? throw new InvalidOperationException("dbus-daemon did not start");
            var address = await process.StandardOutput.ReadLineAsync() ?? throw new InvalidOperationException("dbus-daemon printed no address");
            return new PrivateBus(process, directory, address.Trim());
        }
        catch
        {
            await StopAsync(process, directory);
            throw;
        }
    }

    public Task<DBusConnection> ConnectAsync() => Task.Run(async () =>
    {
        var connection = new DBusConnection(Address);
        await connection.ConnectAsync().ConfigureAwait(false);
        return connection;
    });

    public async ValueTask DisposeAsync() => await StopAsync(process, Directory);

    private static async Task StopAsync(Process? process, string directory)
    {
        if (process is not null)
        {
            process.Kill(true);
            await process.WaitForExitAsync();
            process.Dispose();
        }

        System.IO.Directory.Delete(directory, true);
    }
}
