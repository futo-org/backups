using System.Net.Sockets;

using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

[CollectionDefinition(nameof(BusEnvironment), DisableParallelization = true)]
public sealed class BusEnvironment;

[Collection(nameof(BusEnvironment))]
public sealed class SecretStoresTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-file-only-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public async Task FileOnlyPersistsOwnerOnlySecretsWithoutConnectingToABus()
    {
        const string session = "DBUS_SESSION_BUS_ADDRESS";
        const string system = "DBUS_SYSTEM_BUS_ADDRESS";
        var previousSession = Environment.GetEnvironmentVariable(session);
        var previousSystem = Environment.GetEnvironmentVariable(system);
        var socketName = $"futo-file-only-{Guid.NewGuid():N}";
        using var listener = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        listener.Bind(new UnixDomainSocketEndPoint($"\0{socketName}"));
        listener.Listen();
        Environment.SetEnvironmentVariable(session, $"unix:abstract={socketName}");
        Environment.SetEnvironmentVariable(system, $"unix:abstract={socketName}");
        try
        {
            Assert.Equal($"unix:abstract={socketName}", DBusAddress.Session);
            Assert.Equal($"unix:abstract={socketName}", DBusAddress.System);
            var state = Path.Combine(directory, "state");
            var file = Path.Combine(state, "secrets.json");
            var store = SecretStores.FileOnly(state);
            Assert.Equal(SecretStorage.File, store.Storage);
            await store.SetAsync(SecretKey.AccessToken, "token", TestContext.Current.CancellationToken);
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(file));
            store.Set(SecretKey.MasterKey, "key");
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(file));

            var reopened = SecretStores.FileOnly(state);
            await reopened.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);
            Assert.Equal("token", reopened.Get(SecretKey.AccessToken));
            Assert.Equal("key", reopened.Get(SecretKey.MasterKey));
            reopened.EndStartup();
            await reopened.DeleteAsync(SecretKey.AccessToken);
            var afterTokenDelete = SecretStores.FileOnly(state);
            await afterTokenDelete.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);
            Assert.Null(afterTokenDelete.Get(SecretKey.AccessToken));
            Assert.Equal("key", afterTokenDelete.Get(SecretKey.MasterKey));
            afterTokenDelete.EndStartup();
            reopened.Delete(SecretKey.MasterKey);
            Assert.Empty(Directory.EnumerateFileSystemEntries(state));
            Assert.False(listener.Poll(TimeSpan.Zero, SelectMode.SelectRead));
        }
        finally
        {
            Environment.SetEnvironmentVariable(session, previousSession);
            Environment.SetEnvironmentVariable(system, previousSystem);
        }
    }
}
