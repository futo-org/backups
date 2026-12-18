using System.Reflection;
using System.Runtime.InteropServices;

using FutoBackups.Linux.Cli;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

_ = NativeUser.SetMask(0x3f);
using var cancellation = new CancellationTokenSource();
Console.CancelKeyPress += (_, signal) =>
{
    if (cancellation.IsCancellationRequested) return;
    signal.Cancel = true;
    cancellation.Cancel();
};

using var http = new HttpClient();
var diagnostics = new MachineDiagnostics(Profile.System, ProcessLauncher.RunAsync,
    () => new SnapshotHelper(DBusConnection.System, CliConstants.DiagnosticTimeout), new Discovery(http, retryDelays: []));
var host = new AccountHost(Profile.System, Environment.MachineName, Environment.GetEnvironmentVariable("FUTO_BACKUPS_SERVER_SELECTION") == "1",
    Random.Shared, TimeProvider.System, InstanceServices.Build, InstancePlatform.ReadStatusMachine);
var app = new CliApp(new ConsoleTerminal(cancellation.Token), NativeUser.GetEffectiveUserId, ApplicationVersion.Read(Assembly.GetExecutingAssembly()), diagnostics, host);
return await app.RunAsync(args, cancellation.Token);

internal static partial class NativeUser
{
    [LibraryImport("libc", EntryPoint = "umask")]
    internal static partial uint SetMask(uint mask);

    [LibraryImport("libc", EntryPoint = "geteuid")]
    internal static partial uint GetEffectiveUserId();
}
