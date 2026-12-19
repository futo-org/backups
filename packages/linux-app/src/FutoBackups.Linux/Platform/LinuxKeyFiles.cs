using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxKeyFiles : IKeyFiles
{
    public Task WriteSecretAsync(string path, string text) => OwnerOnlyFile.WriteAsync(path, text);
}
