using System.Runtime.InteropServices;

using FutoBackups.Core.Onboarding;

namespace FutoBackups.Platform;

public sealed class WindowsKnownFolders : IKnownFolders
{
    public string Home { get; } = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    public string PathOf(StandardFolder folder) => folder switch
    {
        StandardFolder.Documents => Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
        StandardFolder.Desktop => Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
        StandardFolder.Pictures => Environment.GetFolderPath(Environment.SpecialFolder.MyPictures),
        StandardFolder.Videos => Environment.GetFolderPath(Environment.SpecialFolder.MyVideos),
        StandardFolder.Music => Environment.GetFolderPath(Environment.SpecialFolder.MyMusic),
        _ => SHGetKnownFolderPath(DownloadsFolderId, KnownFolderDontVerify, IntPtr.Zero, out var path) == 0 ? path : Path.Combine(Home, "Downloads"),
    };

    private const uint KnownFolderDontVerify = 0x4000;

    private static readonly Guid DownloadsFolderId = new("374DE290-123F-4565-9164-39C4925E467B");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHGetKnownFolderPath(in Guid folderId, uint flags, IntPtr token, [MarshalAs(UnmanagedType.LPWStr)] out string path);
}
