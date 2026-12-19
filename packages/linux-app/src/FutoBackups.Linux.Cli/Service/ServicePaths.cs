using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Service;

internal static class ServicePaths
{
    public static InstanceLock? TryAcquire(Profile profile) => ProfileLock.TryAcquire(profile);

    public static void PrepareSocket(string path)
    {
        try
        {
            PrivateStorage.EnsureDirectory(Path.GetDirectoryName(path)!);
            if (PrivateStorage.IsSocket(path)) File.Delete(path);
        }
        catch (InvalidDataException error)
        {
            throw new UnauthorizedAccessException(null, error);
        }
    }
}
