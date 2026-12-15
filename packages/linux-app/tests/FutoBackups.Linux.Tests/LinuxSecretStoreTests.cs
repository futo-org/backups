using FutoBackups.Core.State;
using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Tests;

public sealed class LinuxSecretStoreTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-store-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public async Task PreparingReadsTheKeyringOffTheCallersThreadWhileAPromptIsOpen()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token", ["master-key"] = "key" };
        var caller = Environment.CurrentManagedThreadId;
        var store = Store(keyring);

        var preparing = store.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);

        Assert.True(keyring.Entered.Wait(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
        Assert.False(preparing.IsCompleted);
        keyring.Gate.Set();
        await preparing;
        Assert.NotEqual(caller, keyring.ReadThread);
        Assert.Equal("token", store.Get(SecretKey.AccessToken));
        Assert.Equal("key", store.Get(SecretKey.MasterKey));
        Assert.Equal(2, keyring.Reads);
    }

    [Fact]
    public async Task APreparedValueIsServedUntilStartupEnds()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token" };
        keyring.Gate.Set();
        var store = Store(keyring);

        await store.PrepareAsync([SecretKey.AccessToken]);
        Assert.Equal("token", store.Get(SecretKey.AccessToken));
        Assert.Equal("token", store.Get(SecretKey.AccessToken));

        Assert.Equal(1, keyring.Reads);
    }

    [Theory]
    [InlineData("rotation")]
    [InlineData(null)]
    public async Task PreparingEveryStartupKeyServesThePendingKeyRotationWithoutAnotherRead(string? rotation)
    {
        var keyring = new GatedSecrets { ["access-token"] = "token", ["master-key"] = "key" };
        if (rotation is not null)
        {
            keyring["pending-key-rotation"] = rotation;
        }

        keyring.Gate.Set();
        var store = Store(keyring);

        await store.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey, SecretKey.PendingKeyRotation]);

        Assert.Equal(rotation, store.Get(SecretKey.PendingKeyRotation));
        Assert.Equal(rotation, store.Get(SecretKey.PendingKeyRotation));
        Assert.Equal(3, keyring.Reads);
    }

    [Fact]
    public async Task ADismissedPromptReachesTheReaderAsTheSameErrorWithoutASecondPrompt()
    {
        var keyring = new GatedSecrets { Failure = new SecretPromptDismissedException() };
        keyring.Gate.Set();
        var store = Store(keyring);

        await store.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);

        Assert.Throws<SecretPromptDismissedException>(() => store.Get(SecretKey.AccessToken));
        Assert.Throws<SecretPromptDismissedException>(() => store.Get(SecretKey.MasterKey));
        Assert.Equal(1, keyring.Reads);
    }

    [Fact]
    public async Task WritingOrDeletingReplacesThePreparedValue()
    {
        var keyring = new GatedSecrets { ["access-token"] = "old", ["master-key"] = "key" };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);

        store.Set(SecretKey.AccessToken, "new");
        store.Delete(SecretKey.MasterKey);

        Assert.Equal("new", store.Get(SecretKey.AccessToken));
        Assert.Null(store.Get(SecretKey.MasterKey));
        Assert.Equal(2, keyring.Reads);
    }

    [Fact]
    public async Task AWriteThatFailsLeavesTheKeyringToAnswerTheNextRead()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token", WriteFailure = new SecretLockedException() };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);

        Assert.Throws<SecretLockedException>(() => store.Set(SecretKey.AccessToken, "new"));
        keyring["access-token"] = "changed";

        Assert.Equal("changed", store.Get(SecretKey.AccessToken));
        Assert.Equal(2, keyring.Reads);
    }

    [Fact]
    public async Task WritingInTheBackgroundReplacesThePreparedValue()
    {
        var keyring = new GatedSecrets { ["access-token"] = "old" };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);

        await store.SetAsync(SecretKey.AccessToken, "new", TestContext.Current.CancellationToken);

        Assert.Equal("new", store.Get(SecretKey.AccessToken));
        Assert.Equal(1, keyring.Reads);
    }

    [Fact]
    public async Task ABackgroundWriteThatFailsLeavesTheKeyringToAnswerTheNextRead()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token", WriteFailure = new SecretLockedException() };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);

        await Assert.ThrowsAsync<SecretLockedException>(() => store.SetAsync(SecretKey.AccessToken, "new", TestContext.Current.CancellationToken));
        keyring["access-token"] = "changed";

        Assert.Equal("changed", store.Get(SecretKey.AccessToken));
        Assert.Equal(2, keyring.Reads);
    }

    [Fact]
    public async Task EndingStartupDropsWhatWasNotRead()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token" };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);
        keyring["access-token"] = "changed";

        store.EndStartup();

        Assert.Equal("changed", store.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task PreparingMovesTheFileIntoTheKeyringAndReportsWhereSecretsLive()
    {
        var file = new FileSecrets(Path.Combine(directory, "secrets.json"));
        file.Set("access-token", "token");
        var keyring = new GatedSecrets();
        keyring.Gate.Set();
        var store = new LinuxSecretStore(new PreferredSecrets(true, keyring, file, new FileSecrets(Path.Combine(directory, "keyring-leftovers.json"))));

        await store.PrepareAsync([SecretKey.AccessToken]);

        Assert.Equal(SecretStorage.Keyring, store.Storage);
        Assert.Equal("token", store.Get(SecretKey.AccessToken));
        Assert.False(File.Exists(file.FilePath));
    }

    private LinuxSecretStore Store(INamedSecrets keyring) =>
        new(new PreferredSecrets(true, keyring, new FileSecrets(Path.Combine(directory, "unused.json")), new FileSecrets(Path.Combine(directory, "unused-leftovers.json"))));

    private sealed class GatedSecrets : INamedSecrets
    {
        private readonly Dictionary<string, string> values = [];
        private int reads;

        public ManualResetEventSlim Gate { get; } = new();

        public ManualResetEventSlim Entered { get; } = new();

        public Exception? Failure { get; init; }

        public Exception? WriteFailure { get; init; }

        public int Reads => Volatile.Read(ref reads);

        public int ReadThread { get; private set; }

        public string this[string name]
        {
            set => values[name] = value;
        }

        public string? Get(string name)
        {
            ReadThread = Environment.CurrentManagedThreadId;
            Interlocked.Increment(ref reads);
            Entered.Set();
            Assert.True(Gate.Wait(TimeSpan.FromSeconds(10)), "The test did not release the keyring read.");
            if (Failure is not null) throw Failure;
            return values.GetValueOrDefault(name);
        }

        public void Set(string name, string value)
        {
            if (WriteFailure is not null) throw WriteFailure;
            values[name] = value;
        }

        public Task SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Set(name, value);
            return Task.CompletedTask;
        }

        public void Delete(string name) => values.Remove(name);
    }
}
