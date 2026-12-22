using System.Text.Json;

using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Tests;

public sealed class DeviceDashboardTests
{
    [Fact]
    public async Task ServiceFollowsDesktopSignInChangesWithoutSharingRecoveryKeys()
    {
        var store = new InMemorySecretStore();
        var config = AppConfig.Defaults("test", "/home/test", DesktopPlatform.Linux) with { AccountId = "owner" };
        var service = new DeviceAccountService(() => store.Get(SecretKey.AccessToken), () => config,
            (_, _) => Task.FromResult(new ServerInfo(new Uri("https://test.invalid/api"))));
        var cancellation = TestContext.Current.CancellationToken;
        Assert.Equal("{}", (await service.ReadAsync(cancellation)).Account);
        store.Set(SecretKey.AccessToken, "synthetic");
        store.Set(SecretKey.MasterKey, "private");
        var update = (await service.ReadAsync(cancellation)).Account;
        Assert.NotNull(update);
        using var parsed = JsonDocument.Parse(update);
        Assert.Equal("synthetic", parsed.RootElement.GetProperty("token").GetString());
        Assert.Equal("owner", parsed.RootElement.GetProperty("owner").GetString());
        Assert.Equal("https://test.invalid/api", parsed.RootElement.GetProperty("root").GetString());
        Assert.DoesNotContain("private", update);
        store.Delete(SecretKey.AccessToken);
        Assert.Equal("{}", (await service.ReadAsync(cancellation)).Account);
    }

    [Fact]
    public async Task AccountReaderFollowsDesktopMigrationToKeyring()
    {
        var dir = Directory.CreateTempSubdirectory("device-keyring-");
        try
        {
            var available = false;
            var keyring = new PreferredSecretsTests.DictionarySecrets();
            var file = new FileSecrets(Path.Combine(dir.FullName, "state", "secrets.json"));
            var leftovers = new FileSecrets(Path.Combine(dir.FullName, "state", "leftovers.json"));
            LinuxSecretStore OpenStore() => new(new PreferredSecrets(() => available, keyring, file, leftovers));
            var desktop = OpenStore();
            desktop.Set(SecretKey.AccessToken, "synthetic");
            desktop.Set(SecretKey.MasterKey, "private");
            var service = new DeviceAccountService(
                DeviceAccountService.AccessTokenReader(file, leftovers, () => available, () => keyring.Get(SecretKey.AccessToken.Name())),
                () => AppConfig.Defaults("test", "/home/test", DesktopPlatform.Linux),
                (_, _) => Task.FromResult(new ServerInfo(new Uri("https://test.invalid/api"))));
            var cancellation = TestContext.Current.CancellationToken;
            Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
            available = true;
            Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
            Assert.Equal("synthetic", desktop.Get(SecretKey.AccessToken));
            Assert.Equal("private", desktop.Get(SecretKey.MasterKey));
            Assert.Empty(keyring.Values);
            Assert.Empty(leftovers.Names);
            Assert.Equal("synthetic", OpenStore().Get(SecretKey.AccessToken));
            Assert.Empty(file.Names);
            Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
        }
        finally
        {
            dir.Delete(true);
        }
    }

    [Fact]
    public async Task RestartWithoutKeyringPreservesUnlocksUntilConfirmedSignOut()
    {
        var dir = Directory.CreateTempSubdirectory("device-restart-");
        try
        {
            var file = new FileSecrets(Path.Combine(dir.FullName, "state", "secrets.json"));
            var leftovers = new FileSecrets(Path.Combine(dir.FullName, "state", "leftovers.json"));
            var available = false;
            string? token = "synthetic";
            DeviceAccountService Start() => new(
                DeviceAccountService.AccessTokenReader(file, leftovers, () => available, () => token),
                () => AppConfig.Defaults("test", dir.FullName, DesktopPlatform.Linux),
                (_, _) => Task.FromResult(new ServerInfo(new Uri("https://test.invalid/api"))));
            var cancellation = TestContext.Current.CancellationToken;
            var service = Start();
            var first = await service.ReadAsync(cancellation);
            Assert.Null(first.Account);
            Assert.NotNull(first.Limits);
            Assert.Null((await service.ReadAsync(cancellation)).Account);
            available = true;
            Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
            token = null;
            Assert.Equal("{}", (await service.ReadAsync(cancellation)).Account);

            available = false;
            file.Set(SecretKey.AccessToken.Name(), "file-token");
            service = Start();
            Assert.Contains("file-token", (await service.ReadAsync(cancellation)).Account);
            file.Delete(SecretKey.AccessToken.Name());
            Assert.Equal("{}", (await service.ReadAsync(cancellation)).Account);
        }
        finally
        {
            dir.Delete(true);
        }
    }

    [Fact]
    public void AccountReaderIgnoresKeyringEntriesPendingDeletion()
    {
        var dir = Directory.CreateTempSubdirectory("device-leftovers-");
        try
        {
            var file = new FileSecrets(Path.Combine(dir.FullName, "state", "secrets.json"));
            var leftovers = new FileSecrets(Path.Combine(dir.FullName, "state", "leftovers.json"));
            leftovers.Set(SecretKey.AccessToken.Name(), string.Empty);
            Assert.Null(DeviceAccountService.AccessTokenReader(file, leftovers, () => true, () => "old")());
        }
        finally
        {
            dir.Delete(true);
        }
    }

    private sealed class TestStore : ISecretStore
    {
        public bool Unavailable { get; set; }
        public string? Token { get; set; } = "synthetic";

        public string? Get(SecretKey key) => Unavailable ? throw new IOException("Unavailable") : Token;

        public void Set(SecretKey key, string value) => throw new NotSupportedException();

        public void Delete(SecretKey key) => throw new NotSupportedException();

        public string FailureMessage(Exception error) => error.Message;
    }

    [Fact]
    public async Task ReadFailureSkipsTheUpdateAndOnlyAConfirmedDeletionSignsOut()
    {
        var store = new TestStore();
        var service = new DeviceAccountService(() => store.Get(SecretKey.AccessToken),
            () => AppConfig.Defaults("test", "/home/test", DesktopPlatform.Linux),
            (_, _) => Task.FromResult(new ServerInfo(new Uri("https://test.invalid/api"))));
        var cancellation = TestContext.Current.CancellationToken;
        Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
        store.Unavailable = true;
        Assert.Null((await service.ReadAsync(cancellation)).Account);
        store.Unavailable = false;
        Assert.Contains("synthetic", (await service.ReadAsync(cancellation)).Account);
        store.Token = null;
        Assert.Equal("{}", (await service.ReadAsync(cancellation)).Account);
    }

    [Fact]
    public async Task DesktopLimitsFollowSettingsEvenWhenTheKeyringIsLocked()
    {
        var config = AppConfig.Defaults("test", "/home/test", DesktopPlatform.Linux) with
        {
            UploadConnections = 3,
            Throttle = new Throttle(524288, "22:00-07:00"),
        };
        var store = new TestStore();
        var service = new DeviceAccountService(() => store.Get(SecretKey.AccessToken), () => config,
            (_, _) => Task.FromResult(new ServerInfo(new Uri("https://test.invalid/api"), 32, "8")));
        var cancellation = TestContext.Current.CancellationToken;
        var first = await service.ReadAsync(cancellation);
        Assert.NotNull(first.Account);
        Assert.NotNull(first.Limits);
        using var start = JsonDocument.Parse(first.Limits);
        var options = start.RootElement.GetProperty("limits");
        Assert.Equal(3, options.GetProperty("connections").GetInt32());
        Assert.Equal(32, options.GetProperty("packSizeMiB").GetInt32());
        Assert.Equal(524288, options.GetProperty("throttle").GetProperty("bytesPerSec").GetInt64());
        Assert.Equal("22:00-07:00", options.GetProperty("throttle").GetProperty("quietHours").GetString());
        Assert.DoesNotContain("synthetic", first.Limits);

        config = config with { UploadConnections = null, Throttle = Throttle.Unthrottled };
        store.Unavailable = true;
        var next = await service.ReadAsync(cancellation);
        Assert.Null(next.Account);
        Assert.NotNull(next.Limits);
        using var latest = JsonDocument.Parse(next.Limits);
        var changed = latest.RootElement.GetProperty("limits");
        Assert.Equal(8, changed.GetProperty("connections").GetInt32());
        Assert.Equal(0, changed.GetProperty("throttle").GetProperty("bytesPerSec").GetInt64());
        Assert.Equal("", changed.GetProperty("throttle").GetProperty("quietHours").GetString());
    }

    [Fact]
    public void OpensOnlyLoopbackInvitations()
    {
        var token = new string('a', 64);
        var url = $"http://127.0.0.1:45000/#{token}";
        Assert.Equal(url, DeviceDashboard.ParseLink(url + "\n")?.AbsoluteUri);
        Assert.Null(DeviceDashboard.ParseLink($"http://192.0.2.1:45000/#{token}"));
        Assert.Null(DeviceDashboard.ParseLink($"http://admin@127.0.0.1:45000/#{token}"));
        Assert.Null(DeviceDashboard.ParseLink($"http://127.0.0.1:45000/?key=#{token}"));
        Assert.Null(DeviceDashboard.ParseLink("http://127.0.0.1:45000/#short"));
        Assert.Null(DeviceDashboard.ParseLink(url + "a"));
        Assert.Null(DeviceDashboard.ParseLink(url.Replace('a', 'z')));
    }
}
