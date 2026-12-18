using System.Reflection;

namespace FutoBackups.Linux.Platform;

public static class ApplicationVersion
{
    public static string Read(Assembly executable)
    {
        ArgumentNullException.ThrowIfNull(executable);
        return executable.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "dev";
    }
}
