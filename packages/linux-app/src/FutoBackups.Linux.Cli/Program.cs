using System.Reflection;
using System.Runtime.InteropServices;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

_ = NativeUser.SetMask(0x3f);
using var cancellation = new CancellationTokenSource();
using var terminate = PosixSignalRegistration.Create(PosixSignal.SIGTERM, Stop);
using var interrupt = PosixSignalRegistration.Create(PosixSignal.SIGINT, Stop);

void Stop(PosixSignalContext signal)
{
    if (cancellation.IsCancellationRequested) return;
    signal.Cancel = true;
    cancellation.Cancel();
}

using var http = new HttpClient();
var diagnostics = new MachineDiagnostics(Profile.System, ProcessLauncher.RunAsync,
    () => new SnapshotHelper(DBusConnection.System, CliConstants.DiagnosticTimeout), new Discovery(http, retryDelays: []));
var host = new AccountHost(Profile.System, Environment.MachineName, Environment.GetEnvironmentVariable("FUTO_BACKUPS_SERVER_SELECTION") == "1",
    Random.Shared, TimeProvider.System, InstanceServices.Build, InstancePlatform.ReadStatusMachine);
var terminal = new ConsoleTerminal(cancellation.Token);
var version = ApplicationVersion.Read(Assembly.GetExecutingAssembly());
var local = new LocalCommands(diagnostics, host, version);
using var scheduled = new ScheduledHost(host, version, diagnostics.StatusAsync, local.ExecuteAsync, post =>
    new MachineHost(DBusConnection.System, null, Verbs.Executable, () => Text.StatusBackingUp, () => false,
        post, task => _ = ObserveAsync(task), host.Clock));
var service = ServiceRuntime.System(host.Profile, version, scheduled, local.ExecuteAsync, terminal);
var app = new CliApp(terminal, NativeUser.GetEffectiveUserId, version, service.RunAsync, host.Clock);
return Dispatcher.Run(() => app.RunAsync(args, cancellation.Token));

static async Task ObserveAsync(Task task) => await task.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);

internal static partial class NativeUser
{
    [LibraryImport("libc", EntryPoint = "umask")]
    internal static partial uint SetMask(uint mask);

    [LibraryImport("libc", EntryPoint = "geteuid")]
    internal static partial uint GetEffectiveUserId();
}
