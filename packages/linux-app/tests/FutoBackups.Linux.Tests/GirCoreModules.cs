[assembly: AssemblyFixture(typeof(FutoBackups.Linux.Tests.GirCoreModules))]

namespace FutoBackups.Linux.Tests;

// GirCore marks a module initialised before it registers the module's library resolver, so initialising one from
// tests that run in parallel lets a test call the library before it can be found.
public sealed class GirCoreModules
{
    public GirCoreModules()
    {
        GLib.Module.Initialize();
        GObject.Module.Initialize();
        Gio.Module.Initialize();
        Cairo.Module.Initialize();
        Pango.Module.Initialize();
        PangoCairo.Module.Initialize();
    }
}
