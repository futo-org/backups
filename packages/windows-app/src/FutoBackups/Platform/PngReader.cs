using System.Runtime.InteropServices.WindowsRuntime;

using Windows.Storage.Streams;

namespace FutoBackups.Platform;

public static class PngReader
{
    public static async Task<IRandomAccessStream> OpenAsync(byte[] png)
    {
        var stream = new InMemoryRandomAccessStream();
        await stream.WriteAsync(png.AsBuffer());
        stream.Seek(0);
        return stream;
    }
}
