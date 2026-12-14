namespace FutoBackups.Linux;

public static class LinuxApp
{
    public const string Id = "org.futo.Backups";

    public static int Run(string[] args)
    {
        var application = Adw.Application.New(Id, Gio.ApplicationFlags.HandlesCommandLine);
        MainWindow? window = null;

        application.OnStartup += (_, _) =>
        {
            AppIcons.Register();
        };

        application.OnCommandLine += (_, _) =>
        {
            window ??= new MainWindow(application);
            window.Present();
            return 0;
        };

        return application.RunWithSynchronizationContext(args);
    }
}
