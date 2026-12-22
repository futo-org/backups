using System.Diagnostics;
using System.Runtime.InteropServices;

using Windows.ApplicationModel.DataTransfer;
using Windows.Storage.Streams;
using Windows.System;

namespace FutoBackups.Platform;

public static class FileExplorer
{
    public static async Task OpenAsync(string folder)
    {
        var existing = folder;
        while (!Directory.Exists(existing) && Path.GetDirectoryName(existing) is { } parent) existing = parent;
        await Launcher.LaunchFolderPathAsync(existing);
    }

    public static async Task RevealAsync(string path)
    {
        var item = Path.Exists(path) ? ILCreateFromPathW(path) : 0;
        if (item == 0)
        {
            await OpenAsync(path);
            return;
        }

        try
        {
            _ = SHOpenFolderAndSelectItems(item, 0, 0, 0);
        }
        finally
        {
            ILFree(item);
        }
    }

    public static void OpenUrl(Uri url) => Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });

    public static bool Copy(string text)
    {
        var package = new DataPackage();
        package.SetText(text);
        return Clipboard.SetContentWithOptions(package, new ClipboardContentOptions { IsAllowedInHistory = false, IsRoamable = false });
    }

    public static async Task<bool> CopyImageAsync(byte[] png)
    {
        var package = new DataPackage();
        package.SetBitmap(RandomAccessStreamReference.CreateFromStream(await PngReader.OpenAsync(png)));
        return Clipboard.SetContentWithOptions(package, new ClipboardContentOptions());
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern nint ILCreateFromPathW(string path);

    [DllImport("shell32.dll")]
    private static extern int SHOpenFolderAndSelectItems(nint folder, uint count, nint items, uint flags);

    [DllImport("shell32.dll")]
    private static extern void ILFree(nint item);
}
