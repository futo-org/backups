using FutoBackups.Presentation;

namespace FutoBackups.Linux.Debug;

internal sealed class MockReportClipboard : IClipboard
{
    public string? Text { get; private set; }

    public void Clear() => Text = null;

    public bool Copy(string text)
    {
        Text = text;
        return true;
    }

    public bool CopySecret(string text) => false;

    public Task<bool> CopyImageAsync(byte[] png) => Task.FromResult(false);
}
