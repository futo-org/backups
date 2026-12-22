using System.Runtime.InteropServices;

using FutoBackups.Linux;
using FutoBackups.Linux.Binding;

if (args is ["--device-service"])
{
    return await FutoBackups.Linux.Platform.DeviceAccountService.RunAsync();
}

Adw.Module.Initialize();
GLib.Functions.SetPrgname(LinuxApp.Id);
GLib.UnhandledException.SetHandler(error => Guard.OnUnhandled(error, "ui"));
TaskScheduler.UnobservedTaskException += (_, args) =>
{
    args.SetObserved();
    Guard.Report(args.Exception.GetBaseException(), "task");
};
AppDomain.CurrentDomain.UnhandledException += (_, args) => Guard.LogCrash(args.ExceptionObject);
using var terminate = PosixSignalRegistration.Create(PosixSignal.SIGTERM, LinuxApp.OnSignal);
using var interrupt = PosixSignalRegistration.Create(PosixSignal.SIGINT, LinuxApp.OnSignal);
return LinuxApp.Run(args);
