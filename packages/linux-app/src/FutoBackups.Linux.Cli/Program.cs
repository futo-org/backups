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

using var http = new HttpClient();
var diagnostics = new MachineDiagnostics(Profile.System, ProcessLauncher.RunAsync,
    () => new SnapshotHelper(DBusConnection.System, CliConstants.DiagnosticTimeout), new Discovery(http, retryDelays: []));
var app = new CliApp(new ConsoleTerminal(), NativeUser.GetEffectiveUserId, ApplicationVersion.Read(Assembly.GetExecutingAssembly()), diagnostics);
return await app.RunAsync(args);

internal static partial class NativeUser
{
    [LibraryImport("libc", EntryPoint = "geteuid")]
    internal static partial uint GetEffectiveUserId();
}
