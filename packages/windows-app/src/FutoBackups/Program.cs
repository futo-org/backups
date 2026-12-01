using System.Runtime.InteropServices;

using FutoBackups.Platform;

using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;

using Velopack;

namespace FutoBackups;

public static class Program
{
    private const uint WaitDefault = 0;
    private const uint WaitInfinite = uint.MaxValue;

    [STAThread]
    public static int Main(string[] args)
    {
        VelopackApp.Build().SetAutoApplyOnStartup(false).Run();
        WinRT.ComWrappersSupport.InitializeComWrappers();
        var instance = AppInstance.FindOrRegisterForKey("FUTO Backups");
        if (!instance.IsCurrent)
        {
            var activation = AppInstance.GetCurrent().GetActivatedEventArgs();
            using var redirected = new ManualResetEvent(false);
            var redirect = Task.Run(() => instance.RedirectActivationToAsync(activation).AsTask());
            _ = redirect.ContinueWith(_ => redirected.Set(), TaskScheduler.Default);
            _ = CoWaitForMultipleObjects(WaitDefault, WaitInfinite, 1, [redirected.SafeWaitHandle.DangerousGetHandle()], out _);
            redirect.GetAwaiter().GetResult();
            return 0;
        }

        var updates = Updater.CreateManager();
        if (updates.IsInstalled && updates.UpdatePendingRestart is { } pending)
        {
            updates.ApplyUpdatesAndRestart(pending);
            return 0;
        }

        Application.Start(callback =>
        {
            SynchronizationContext.SetSynchronizationContext(new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread()));
            _ = new App(args);
        });
        return 0;
    }

    [DllImport("ole32.dll")]
    private static extern int CoWaitForMultipleObjects(uint flags, uint timeout, uint count, nint[] handles, out uint index);
}
