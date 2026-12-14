using FutoBackups.Linux.Platform.DBus;

namespace FutoBackups.Linux.Platform;

public sealed class SleepInhibitor(Logind logind)
{
    public IDisposable Inhibit(string who, string why)
    {
        var handle = Task.Run(() => logind.InhibitAsync("sleep:idle", who, why, "block")).GetAwaiter().GetResult();
        return handle ?? (IDisposable)new NothingInhibited();
    }

    private sealed class NothingInhibited : IDisposable
    {
        public void Dispose()
        {
        }
    }
}
