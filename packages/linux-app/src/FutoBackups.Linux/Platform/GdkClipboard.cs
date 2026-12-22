using System.Text;

using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GdkClipboard : IClipboard
{
    public bool Copy(string text)
    {
        if (Gdk.Display.GetDefault() is not { } display) return false;
        display.GetClipboard().SetText(text);
        return true;
    }

    public Task<bool> CopyImageAsync(byte[] png) =>
        Task.FromResult(Gdk.Display.GetDefault() is { } display && display.GetClipboard().SetContent(Gdk.ContentProvider.NewForBytes("image/png", GLib.Bytes.New(png))));

    public bool CopySecret(string text)
    {
        if (Gdk.Display.GetDefault() is not { } display) return false;
        Gdk.ContentProvider[] parts =
        [
            Gdk.ContentProvider.NewForBytes("text/plain;charset=utf-8", GLib.Bytes.New(Encoding.UTF8.GetBytes(text))),
            Gdk.ContentProvider.NewForBytes("x-kde-passwordManagerHint", GLib.Bytes.New("secret"u8.ToArray())),
        ];
        var handles = parts.Select(part => GObject.Internal.Object.Ref(part.Handle.DangerousGetHandle())).ToArray();
        var union = Gdk.ContentProvider.NewFromPointer(Gdk.Internal.ContentProvider.NewUnion(handles, (nuint)handles.Length), true);
        return display.GetClipboard().SetContent(union);
    }
}
