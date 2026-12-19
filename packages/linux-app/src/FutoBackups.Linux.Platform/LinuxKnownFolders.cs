using FutoBackups.Core.Onboarding;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxKnownFolders(string home, UserDirectories directories) : IKnownFolders
{
    public string Home => home;

    public UserDirectories Directories => directories;

    public string PathOf(StandardFolder folder) => directories.PathOf(folder switch
    {
        StandardFolder.Documents => UserDirectory.Documents,
        StandardFolder.Desktop => UserDirectory.Desktop,
        StandardFolder.Pictures => UserDirectory.Pictures,
        StandardFolder.Videos => UserDirectory.Videos,
        StandardFolder.Music => UserDirectory.Music,
        _ => UserDirectory.Download,
    });

    public static LinuxKnownFolders Load(XdgDirectories directories) => new(directories.Home, UserDirectories.Load(directories));
}
