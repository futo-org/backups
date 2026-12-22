using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Restic;

public interface IResticProxyHandle : IAsyncDisposable
{
    string Address { get; }

    long UploadedBytes { get; }

    Task SetThrottleAsync(Throttle throttle);

    Task NetworkChangedAsync();
}

public interface IResticProxyLaunching
{
    Task<IResticProxyHandle> StartAsync(Uri apiRoot, Throttle throttle, CancellationToken cancellation = default);
}

public sealed class ResticProxyException(string reason) : PlainMessageException(Text.ErrorHelperCouldNotStart)
{
    public string Reason { get; } = reason;
}

public static class ResticProxyUrls
{
    public static string Repository(string address, string repositoryId, string accessToken) => $"rest:http://{repositoryId}:{accessToken}@{address}";
}

public interface IResticProxyChannel : IAsyncDisposable
{
    Stream Stream { get; }

    string InheritChildEnd();

    ValueTask ReleaseChildEndAsync();
}

public sealed class ResticProxyLauncher(
    ResticProxyCommand command,
    Func<CancellationToken, Task<IResticProxyChannel>> openChannel,
    TimeSpan? readyTimeout = null,
    TimeSpan? progressInterval = null,
    Action<string>? onLog = null) : IResticProxyLaunching
{
    private readonly TimeSpan readyTimeout = readyTimeout ?? TimeSpan.FromSeconds(10);
    private readonly TimeSpan progressInterval = progressInterval ?? TimeSpan.FromMilliseconds(500);

    public async Task<IResticProxyHandle> StartAsync(Uri apiRoot, Throttle throttle, CancellationToken cancellation = default)
    {
        var channel = await openChannel(cancellation);
        var start = command.Prepare();
        start.Environment["RESTIC_PROXY_API_URL"] = apiRoot.AbsoluteUri.TrimEnd('/');
        start.Environment["RESTIC_PROXY_PROGRESS_INTERVAL_MS"] = ((int)progressInterval.TotalMilliseconds).ToString(CultureInfo.InvariantCulture);
        start.Environment["RESTIC_PROXY_THROTTLE_BYTES_PER_SEC"] = throttle.BytesPerSec.ToString(CultureInfo.InvariantCulture);
        start.Environment["RESTIC_PROXY_THROTTLE_QUIET_HOURS"] = throttle.QuietHours;

        Process process;
        try
        {
            start.Environment["RESTIC_PROXY_READY_FD"] = channel.InheritChildEnd();
            process = ResticProxyCommand.Start(start);
        }
        catch (Exception error)
        {
            await channel.DisposeAsync();
            throw error as ResticProxyException ?? new ResticProxyException(error.Message);
        }

        await channel.ReleaseChildEndAsync();
        process.StandardInput.Close();
        _ = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        _ = ResticProxyCommand.ForwardLogAsync(process.StandardError, onLog);

        var reader = new StreamReader(channel.Stream, Encoding.UTF8, false, 4096, true);
        string? line;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            timeout.CancelAfter(readyTimeout);
            line = await reader.ReadLineAsync(timeout.Token);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            line = null;
        }
        catch (Exception)
        {
            ResticProxyCommand.Kill(process);
            reader.Dispose();
            await channel.DisposeAsync();
            throw;
        }

        var address = line is null ? null : TryReadAddress(line);
        if (address is null)
        {
            ResticProxyCommand.Kill(process);
            await channel.DisposeAsync();
            throw new ResticProxyException(line is null ? "timeout or exited before ready" : "invalid ready line");
        }

        return new ProxyHandle(process, channel, reader, address);
    }

    private static string? TryReadAddress(string line)
    {
        try
        {
            using var document = JsonDocument.Parse(line);
            return document.RootElement.TryGetProperty("address", out var address) ? address.GetString() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private sealed class ProxyHandle : IResticProxyHandle
    {
        private readonly Process process;
        private readonly IResticProxyChannel channel;
        private readonly SemaphoreSlim writing = new(1, 1);
        private readonly Task progress;
        private long uploaded;

        public ProxyHandle(Process process, IResticProxyChannel channel, StreamReader reader, string address)
        {
            this.process = process;
            this.channel = channel;
            Address = address;
            progress = Task.Run(async () =>
            {
                try
                {
                    while (await reader.ReadLineAsync() is { } line)
                    {
                        if (ProxyMessages.UploadedBytes(line) is { } total)
                        {
                            Interlocked.Exchange(ref uploaded, total);
                        }
                    }
                }
                catch (IOException)
                {
                }
                catch (ObjectDisposedException)
                {
                }
            });
        }

        public string Address { get; }

        public long UploadedBytes => Interlocked.Read(ref uploaded);

        public Task SetThrottleAsync(Throttle throttle) =>
            SendAsync(new ProxyControl("throttle", new ProxyThrottle(throttle.BytesPerSec, throttle.QuietHours)));

        public Task NetworkChangedAsync() => SendAsync(new ProxyControl("network-changed"));

        private async Task SendAsync(ProxyControl control)
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(control, CompactJsonContext.Default.ProxyControl).Append((byte)'\n').ToArray();
            await writing.WaitAsync();
            try
            {
                await channel.Stream.WriteAsync(bytes);
                await channel.Stream.FlushAsync();
            }
            finally
            {
                writing.Release();
            }
        }

        public async ValueTask DisposeAsync()
        {
            ResticProxyCommand.Kill(process);
            await channel.DisposeAsync();
            await progress;
            process.Dispose();
        }
    }
}

internal sealed record ProxyThrottle(
    [property: JsonPropertyName("bytesPerSec")] long BytesPerSec,
    [property: JsonPropertyName("quietHours")] string QuietHours);

internal sealed record ProxyControl(
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("throttle"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ProxyThrottle? Throttle = null);

internal static class ProxyMessages
{
    public static long? UploadedBytes(string line)
    {
        try
        {
            using var document = JsonDocument.Parse(line);
            var root = document.RootElement;
            return root.TryGetProperty("type", out var type) && type.GetString() == "progress"
                && root.TryGetProperty("uploadedBytes", out var bytes) && bytes.TryGetInt64(out var value)
                ? value
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
