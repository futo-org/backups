namespace FutoBackups.Linux.Platform;

public sealed class LinkLaunches
{
    private readonly Dictionary<Uri, object> attempts = [];

    public event Action<Uri, bool>? Settled;

    public async Task<bool> OpenAsync(Uri url, Func<Uri, Task<bool>> open)
    {
        var attempt = attempts[url] = new object();
        var opened = false;
        try
        {
            opened = await open(url);
            return opened;
        }
        finally
        {
            if (attempts.GetValueOrDefault(url) == attempt)
            {
                attempts.Remove(url);
                Settled?.Invoke(url, opened);
            }
        }
    }
}
