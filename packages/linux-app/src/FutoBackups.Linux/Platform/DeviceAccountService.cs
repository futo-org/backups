using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

using FutoBackups.Core;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

internal sealed class DeviceAccountService(Func<string?> readToken, Func<AppConfig> readConfig, Func<Uri, CancellationToken, Task<ServerInfo>> discover)
{
    private Uri? server;
    private ServerInfo? info;

    internal async Task<(string? Limits, string? Account)> ReadAsync(CancellationToken cancellation)
    {
        AppConfig? config = null;
        string? account = null;
        try
        {
            config = readConfig();
            account = await ReadAccountAsync(config, cancellation).ConfigureAwait(false);
        }
        catch (Exception error) when (error is not OutOfMemoryException and not OperationCanceledException)
        {
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
        }

        if (config is null) return default;
        var options = server == config.ServerUrl ? info?.ConfigFor(null, null) : null;
        return (Limits(config, options), account);
    }

    private static string Limits(AppConfig config, ServerConfig? options)
    {
        using var data = new MemoryStream();
        using (var json = new Utf8JsonWriter(data))
        {
            json.WriteStartObject();
            json.WriteStartObject("limits");
            if (options is not null)
            {
                json.WriteNumber("connections", BackupEngine.ResolvedConnections(config, options, Environment.ProcessorCount));
                json.WriteNumber("packSizeMiB", Math.Clamp(options.ResticPackSizeMiB, ResticContext.MinPackSizeMiB, ResticContext.MaxPackSizeMiB));
            }

            var throttle = config.Throttle ?? Throttle.Unthrottled;
            json.WriteStartObject("throttle");
            json.WriteNumber("bytesPerSec", throttle.BytesPerSec);
            json.WriteString("quietHours", throttle.QuietHours);
            json.WriteEndObject();
            json.WriteEndObject();
            json.WriteEndObject();
        }

        return Encoding.UTF8.GetString(data.ToArray());
    }

    private async Task<string> ReadAccountAsync(AppConfig config, CancellationToken cancellation)
    {
        if (readToken() is not { Length: > 0 } token)
        {
            return "{}";
        }

        if (server != config.ServerUrl || info is null)
        {
            info = await discover(config.ServerUrl, cancellation).ConfigureAwait(false);
            server = config.ServerUrl;
        }

        using var data = new MemoryStream();
        using (var json = new Utf8JsonWriter(data))
        {
            json.WriteStartObject();
            json.WriteString("token", token);
            json.WriteString("root", info.ApiRoot.AbsoluteUri);
            json.WriteString("owner", config.AccountId);
            json.WriteEndObject();
        }

        return Encoding.UTF8.GetString(data.ToArray());
    }

    internal static Func<string?> AccessTokenReader(FileSecrets file, FileSecrets leftovers, Func<bool> available, Func<string?> readKeyring)
    {
        SecretStorage? selected = null;
        return () =>
        {
            var name = SecretKey.AccessToken.Name();
            if (file.Get(name) is { } token)
            {
                selected = SecretStorage.File;
                return token;
            }

            if (leftovers.Get(name) is not null) return null;
            if (selected != SecretStorage.Keyring && !available())
            {
                if (selected == SecretStorage.File) return null;
                throw new IOException("The desktop keyring is unavailable.");
            }

            selected = SecretStorage.Keyring;
            return readKeyring();
        };
    }

    internal static async Task<int> RunAsync()
    {
        using var stop = new CancellationTokenSource();
        void RequestStop(PosixSignalContext signal)
        {
            signal.Cancel = true;
            stop.Cancel();
        }

        using var terminate = PosixSignalRegistration.Create(PosixSignal.SIGTERM, RequestStop);
        using var interrupt = PosixSignalRegistration.Create(PosixSignal.SIGINT, RequestStop);
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
        var directories = XdgDirectories.Current();
        var config = ConfigStore.Standard(DesktopPlatform.Linux);
        var discovery = new Discovery(http);
        var file = new FileSecrets(directories.SecretsFile);
        var leftovers = new FileSecrets(Path.Combine(directories.AppState, "keyring-leftovers.json"));
        using var keyring = new SecretService(DBusConnection.Session);
        var secrets = new KeyringSecrets(keyring, LinuxApp.Id);
        var service = new DeviceAccountService(
            AccessTokenReader(file, leftovers, () => keyring.IsAvailableAsync(stop.Token).GetAwaiter().GetResult(),
                () => secrets.Observe(SecretKey.AccessToken.Name())),
            () => config.Load(Environment.MachineName, directories.Home, DesktopPlatform.Linux),
            discovery.ResolveAsync);

        var start = new ProcessStartInfo("/usr/bin/futo-backups-devices")
        {
            ArgumentList = { "managed" },
            UseShellExecute = false,
            RedirectStandardInput = true,
        };
        using var child = Process.Start(start);
        if (child is null) return 1;
        var wait = child.WaitForExitAsync();
        try
        {
            using var input = child.StandardInput;
            while (!wait.IsCompleted && !stop.IsCancellationRequested)
            {
                var (limits, account) = await service.ReadAsync(stop.Token).ConfigureAwait(false);
                if (limits is not null) await input.WriteLineAsync(limits.AsMemory(), stop.Token).ConfigureAwait(false);
                if (account is not null) await input.WriteLineAsync(account.AsMemory(), stop.Token).ConfigureAwait(false);
                await Task.WhenAny(wait, Task.Delay(TimeSpan.FromSeconds(5), stop.Token)).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
        }
        catch (IOException)
        {
        }

        try
        {
            await wait.WaitAsync(TimeSpan.FromSeconds(27)).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            try
            {
                child.Kill(entireProcessTree: true);
            }
            catch (InvalidOperationException)
            {
            }

            return 1;
        }

        return child.ExitCode;
    }
}
