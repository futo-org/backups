using System.Text.Json;

using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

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

        Assert.Same(keyring.Failure, Assert.Throws<SecretStoreException>(() => store.Get(SecretKey.AccessToken)).InnerException);
        Assert.Same(keyring.Failure, Assert.Throws<SecretStoreException>(() => store.Get(SecretKey.MasterKey)).InnerException);
        Assert.Equal(1, keyring.Reads);
    }

    [Fact]
    public void AKeyringFailureReachesTheAppAsItsPlainMessage()
    {
        var keyring = new GatedSecrets { Failure = new DBusErrorReplyException("org.freedesktop.DBus.Error.NoReply", "Did not receive a reply"), WriteFailure = new SecretLockedException() };
        keyring.Gate.Set();
        var store = Store(keyring);

        var read = Assert.Throws<SecretStoreException>(() => store.Get(SecretKey.AccessToken));
        var write = Assert.Throws<SecretStoreException>(() => store.Set(SecretKey.AccessToken, "token"));

        Assert.Equal("FUTO Backups could not use the keyring. Try again, or contact FUTO support if it keeps happening. Details: org.freedesktop.DBus.Error.NoReply: Did not receive a reply", ErrorMessage.Text(read, "FUTO Cloud"));
        Assert.Equal("FUTO Backups could not use the keyring because it is locked. Unlock it, then try again.", ErrorMessage.Text(write, "FUTO Cloud"));
        Assert.Equal(read.Message, store.FailureMessage(read));
    }

    [Fact]
    public void AFailureOfTheSecretsFileIsLeftForTheAppToWord()
    {
        var path = Path.Combine(directory, "secrets.json");
        File.WriteAllText(path, "{");
        var store = new LinuxSecretStore(new PreferredSecrets(false, new GatedSecrets(), new FileSecrets(path), new FileSecrets(Path.Combine(directory, "keyring-leftovers.json"))));

        Assert.ThrowsAny<JsonException>(() => store.Get(SecretKey.AccessToken));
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

        Assert.IsType<SecretLockedException>(Assert.Throws<SecretStoreException>(() => store.Set(SecretKey.AccessToken, "new")).InnerException);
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

        Assert.IsType<SecretLockedException>((await Assert.ThrowsAsync<SecretStoreException>(() => store.SetAsync(SecretKey.AccessToken, "new", TestContext.Current.CancellationToken))).InnerException);
        keyring["access-token"] = "changed";

        Assert.Equal("changed", store.Get(SecretKey.AccessToken));
        Assert.Equal(2, keyring.Reads);
    }

    [Fact]
    public async Task DeletingInTheBackgroundLeavesTheCallersThreadFreeAndReplacesThePreparedValue()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token" };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);
        keyring.DeleteGate.Reset();
        var caller = Environment.CurrentManagedThreadId;

        var deleting = store.DeleteAsync(SecretKey.AccessToken);

        Assert.True(keyring.DeleteEntered.Wait(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
        Assert.False(deleting.IsCompleted);
        Assert.NotEqual(caller, keyring.DeleteThread);
        keyring.DeleteGate.Set();
        await deleting;
        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.Equal(1, keyring.Reads);
    }

    [Fact]
    public async Task ABackgroundDeleteThatFailsLeavesTheKeyringToAnswerTheNextRead()
    {
        var keyring = new GatedSecrets { ["access-token"] = "token", WriteFailure = new SecretLockedException() };
        keyring.Gate.Set();
        var store = Store(keyring);
        await store.PrepareAsync([SecretKey.AccessToken]);

        var failure = await Assert.ThrowsAsync<SecretStoreException>(() => store.DeleteAsync(SecretKey.AccessToken));
        Assert.IsType<SecretLockedException>(failure.InnerException);
        Assert.Equal(Text.ErrorKeyringLocked, failure.Message);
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

        public ManualResetEventSlim DeleteGate { get; } = new(true);

        public ManualResetEventSlim DeleteEntered { get; } = new();

        public int DeleteThread { get; private set; }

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

        public void Delete(string name)
        {
            DeleteThread = Environment.CurrentManagedThreadId;
            DeleteEntered.Set();
            DeleteGate.Wait(TimeSpan.FromSeconds(10));
            if (WriteFailure is not null) throw WriteFailure;
            values.Remove(name);
        }
    }
}
