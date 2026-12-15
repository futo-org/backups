using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Tests;

public sealed class FileSecretsTests : IDisposable
{
    private const UnixFileMode WorldReadable = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead;

    private readonly string directory = Directory.CreateTempSubdirectory("futo-secrets-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    private string SecretsFile => Path.Combine(directory, "state", "secrets.json");

    [Fact]
    public void SecretsRoundTripThroughAFileOnlyTheUserCanRead()
    {
        var secrets = new FileSecrets(SecretsFile);

        secrets.Set("master-key", "abc");

        Assert.Equal("abc", new FileSecrets(SecretsFile).Get("master-key"));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(SecretsFile));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(Path.GetDirectoryName(SecretsFile)!));
    }

    [Fact]
    public void DeletingTheLastSecretRemovesTheFile()
    {
        var secrets = new FileSecrets(SecretsFile);
        secrets.Set("access-token", "token");

        secrets.Delete("access-token");

        Assert.Null(secrets.Get("access-token"));
        Assert.False(File.Exists(SecretsFile));
    }

    [Fact]
    public void AWriteThatFailsKeepsTheSecretsFileAndReportsItsOwnError()
    {
        var secrets = new FileSecrets(SecretsFile);
        secrets.Set("master-key", "abc");
        var state = Path.GetDirectoryName(SecretsFile)!;
        File.SetUnixFileMode(state, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            try
            {
                using var probe = File.Create(Path.Combine(state, "write-probe"), 1, FileOptions.DeleteOnClose);
                Assert.Skip("This process can write to a directory without write permission.");
            }
            catch (UnauthorizedAccessException)
            {
            }

            Assert.Throws<UnauthorizedAccessException>(() => secrets.Set("access-token", "token"));
        }
        finally
        {
            File.SetUnixFileMode(state, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Assert.Equal("abc", secrets.Get("master-key"));
        Assert.Null(secrets.Get("access-token"));
        Assert.Equal(SecretsFile, Assert.Single(Directory.GetFileSystemEntries(state)));
    }

    [Fact]
    public void AStaleWorldReadableTemporaryFileIsNeverWrittenThrough()
    {
        var state = Directory.CreateDirectory(Path.GetDirectoryName(SecretsFile)!).FullName;
        var stale = SecretsFile + ".tmp";
        File.WriteAllText(stale, "stale");
        File.SetUnixFileMode(stale, WorldReadable);

        new FileSecrets(SecretsFile).Set("master-key", "abc");

        Assert.Equal("stale", File.ReadAllText(stale));
        Assert.Equal(WorldReadable, File.GetUnixFileMode(stale));
        Assert.Equal("abc", new FileSecrets(SecretsFile).Get("master-key"));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(SecretsFile));
        Assert.Equal([SecretsFile, stale], Directory.GetFileSystemEntries(state).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void ASymlinkedTemporaryPathIsNeverFollowed()
    {
        var state = Directory.CreateDirectory(Path.GetDirectoryName(SecretsFile)!).FullName;
        var victim = Path.Combine(directory, "victim");
        File.WriteAllText(victim, "victim");
        File.SetUnixFileMode(victim, WorldReadable);
        File.CreateSymbolicLink(SecretsFile + ".tmp", victim);

        new FileSecrets(SecretsFile).Set("master-key", "abc");

        Assert.Equal("victim", File.ReadAllText(victim));
        Assert.Equal(WorldReadable, File.GetUnixFileMode(victim));
        Assert.Null(new FileInfo(SecretsFile).LinkTarget);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(SecretsFile));
        Assert.Equal("abc", new FileSecrets(SecretsFile).Get("master-key"));
        Assert.Empty(Directory.GetFileSystemEntries(state, ".secrets.json.*.tmp"));
    }

    [Fact]
    public void AReplaceThatFailsLeavesNoTemporaryCopyOfTheSecrets()
    {
        Directory.CreateDirectory(SecretsFile);

        Assert.Throws<IOException>(() => new FileSecrets(SecretsFile).Set("master-key", "abc"));

        Assert.Equal(SecretsFile, Assert.Single(Directory.GetFileSystemEntries(Path.GetDirectoryName(SecretsFile)!)));
    }

    [Fact]
    public void DeletingTheLastSecretAlsoRemovesALeftoverTemporaryCopy()
    {
        var secrets = new FileSecrets(SecretsFile);
        secrets.Set("master-key", "abc");
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(SecretsFile)!, $".secrets.json.{Guid.NewGuid():N}.tmp"), """{"master-key":"abc","access-token":"token"}""");

        secrets.Delete("master-key");

        Assert.Empty(Directory.GetFileSystemEntries(Path.GetDirectoryName(SecretsFile)!));
    }

    [Fact]
    public void AMissingSecretIsNull() => Assert.Null(new FileSecrets(SecretsFile).Get("master-key"));
}

public sealed class PreferredSecretsTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-preferred-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    private FileSecrets File() => new(Path.Combine(directory, "secrets.json"));

    private FileSecrets Leftovers() => new(Path.Combine(directory, "keyring-leftovers.json"));

    [Fact]
    public void WithoutAKeyringSecretsGoToTheFile()
    {
        var keyring = new DictionarySecrets();
        var file = File();

        var secrets = new PreferredSecrets(false, keyring, file, Leftovers());
        secrets.Set("master-key", "abc");

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal("abc", file.Get("master-key"));
        Assert.Empty(keyring.Values);
    }

    [Fact]
    public void AKeyringThatAppearsLaterTakesOverTheFileSecretsAndTheFileGoes()
    {
        var file = File();
        file.Set("master-key", "abc");
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets();

        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Equal(SecretStorage.Keyring, secrets.Storage);
        Assert.Equal("abc", secrets.Get("master-key"));
        Assert.Equal("token", keyring.Values["access-token"]);
        Assert.False(System.IO.File.Exists(file.FilePath));
    }

    [Fact]
    public void ConstructingItTouchesNeitherTheKeyringNorTheFile()
    {
        var file = File();
        const string invalidJson = "invalid json";
        System.IO.File.WriteAllText(file.FilePath, invalidJson);
        var probed = false;
        var keyring = new DictionarySecrets { FailsOn = "*" };

        _ = new PreferredSecrets(() => probed = true, keyring, file, Leftovers());

        Assert.False(probed);
        Assert.Equal(invalidJson, System.IO.File.ReadAllText(file.FilePath));
    }

    [Fact]
    public void TheFirstReadChoosesTheStoreOnce()
    {
        var probes = 0;
        var keyring = new DictionarySecrets();
        keyring.Values["access-token"] = "token";
        var secrets = new PreferredSecrets(() => ++probes > 0, keyring, File(), Leftovers());

        Assert.Equal("token", secrets.Get("access-token"));
        Assert.Equal("token", secrets.Get("access-token"));
        Assert.Equal(1, probes);
    }

    [Fact]
    public void AKeyringThatFailsPartWayLeavesEverySecretInTheFileAndNoCopyInTheKeyring()
    {
        var file = File();
        file.Set("access-token", "token");
        file.Set("master-key", "abc");
        var keyring = new DictionarySecrets { FailsOn = "master-key" };

        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal("token", secrets.Get("access-token"));
        Assert.Equal("abc", secrets.Get("master-key"));
        Assert.Empty(keyring.Values);
        Assert.Empty(Leftovers().Names);
    }

    [Fact]
    public void AKeyringThatAlsoRefusesTheRollbackStillFallsBackToTheFile()
    {
        var file = File();
        file.Set("access-token", "token");
        file.Set("master-key", "abc");
        var keyring = new DictionarySecrets { FailsOn = "master-key", DeleteFails = true };

        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal("abc", secrets.Get("master-key"));
    }

    [Fact]
    public void DeletingASecretTheRollbackLeftInTheKeyringFailsWhileTheKeyringStillRefuses()
    {
        var file = File();
        file.Set("access-token", "token");
        file.Set("master-key", "abc");
        var keyring = new DictionarySecrets { FailsOn = "master-key", DeleteFails = true };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Throws<SecretLockedException>(() => secrets.Delete("access-token"));
        Assert.Null(file.Get("access-token"));
        Assert.Equal("token", keyring.Values["access-token"]);
    }

    [Fact]
    public void TheNextStartRemovesASecretTheRollbackLeftInTheKeyringBeforeUsingIt()
    {
        var file = File();
        file.Set("access-token", "token");
        file.Set("master-key", "abc");
        var keyring = new DictionarySecrets { FailsOn = "master-key", DeleteFails = true };
        var first = new PreferredSecrets(true, keyring, file, Leftovers());
        first.Choose();
        Assert.Throws<SecretLockedException>(() => first.Delete("access-token"));
        keyring.FailsOn = null;
        keyring.DeleteFails = false;

        var next = new PreferredSecrets(true, keyring, File(), Leftovers());

        Assert.Null(next.Get("access-token"));
        Assert.Equal(SecretStorage.Keyring, next.Storage);
        Assert.Equal(new Dictionary<string, string> { ["master-key"] = "abc" }, keyring.Values);
        Assert.Empty(Leftovers().Names);
    }

    [Fact]
    public void AKeyringThatRefusesTheCleanupLeavesTheNextStartOnTheFile()
    {
        var file = File();
        file.Set("access-token", "token");
        file.Set("master-key", "abc");
        var keyring = new DictionarySecrets { FailsOn = "master-key", DeleteFails = true };
        var first = new PreferredSecrets(true, keyring, file, Leftovers());
        first.Choose();
        Assert.Throws<SecretLockedException>(() => first.Delete("access-token"));
        keyring.FailsOn = null;

        var next = new PreferredSecrets(true, keyring, File(), Leftovers());

        Assert.Null(next.Get("access-token"));
        Assert.Equal(SecretStorage.File, next.Storage);
        Assert.Equal("token", keyring.Values["access-token"]);
        Assert.Contains("access-token", Leftovers().Names);
    }

    [Fact]
    public void AKeyringWriteThatTimedOutStaysALeftoverSoACopyThatLandsLateIsDeletedWithTheFileValue()
    {
        var file = File();
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token", Failure = () => new SecretServiceTimeoutException() };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();
        keyring.Values["access-token"] = "token";

        secrets.Delete("access-token");

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Empty(keyring.Values);
        Assert.Contains("access-token", Leftovers().Names);
    }

    [Fact]
    public void AKeyringWriteThatTimedOutAndLandsAfterTheDeleteIsRemovedByTheNextStart()
    {
        var file = File();
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token", Failure = () => new SecretServiceTimeoutException() };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        secrets.Delete("access-token");
        keyring.Values["access-token"] = "token";
        keyring.FailsOn = null;
        var next = new PreferredSecrets(true, keyring, File(), Leftovers());

        Assert.Null(next.Get("access-token"));
        Assert.Equal(SecretStorage.Keyring, next.Storage);
        Assert.Empty(keyring.Values);
        Assert.Empty(Leftovers().Names);
    }

    [Fact]
    public void AKeyringWriteThatTimedOutStaysALeftoverThroughTheDeleteEvenWhenItsRollbackFailed()
    {
        var file = File();
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token", DeleteFails = true, Failure = () => new SecretServiceTimeoutException() };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();
        keyring.DeleteFails = false;

        secrets.Delete("access-token");

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Contains("access-token", Leftovers().Names);
    }

    [Fact]
    public void AFailureThatIsNotTheKeyringsReachesTheCaller()
    {
        var file = File();
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token", Failure = () => new InvalidOperationException("not a keyring failure") };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());

        Assert.Throws<InvalidOperationException>(secrets.Choose);
        Assert.Equal("token", file.Get("access-token"));
    }

    [Fact]
    public void AFailedMovePutsBackTheKeyringValuesItReplaced()
    {
        var file = File();
        file.Set("master-key", "new");
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token" };
        keyring.Values["master-key"] = "old";

        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal(new Dictionary<string, string> { ["master-key"] = "old" }, keyring.Values);
        Assert.Equal("new", secrets.Get("master-key"));
    }

    [Fact]
    public void AFailureThatIsNotTheKeyringsLeavesTheChoiceOpenForTheNextRead()
    {
        var file = File();
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets { FailsOn = "access-token", Failure = () => new InvalidOperationException("not a keyring failure") };
        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        Assert.Throws<InvalidOperationException>(secrets.Choose);

        keyring.FailsOn = null;

        Assert.Equal("token", secrets.Get("access-token"));
        Assert.Equal(SecretStorage.Keyring, secrets.Storage);
        Assert.False(System.IO.File.Exists(file.FilePath));
    }

    [Fact]
    public void AWriteThatFailsAfterReachingTheKeyringIsPutBackToo()
    {
        var file = File();
        file.Set("master-key", "new");
        var keyring = new DictionarySecrets { FailsOn = "master-key", WritesBeforeFailing = true };
        keyring.Values["master-key"] = "old";

        var secrets = new PreferredSecrets(true, keyring, file, Leftovers());
        secrets.Choose();

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal("old", keyring.Values["master-key"]);
    }

    internal sealed class DictionarySecrets : INamedSecrets
    {
        public Dictionary<string, string> Values { get; } = [];

        public string? FailsOn { get; set; }

        public bool DeleteFails { get; set; }

        public Func<Exception> Failure { get; init; } = () => new SecretLockedException();

        public string? Get(string name) => Values.GetValueOrDefault(name);

        public bool WritesBeforeFailing { get; init; }

        public void Set(string name, string value)
        {
            if (FailsOn is "*" || name == FailsOn)
            {
                if (WritesBeforeFailing)
                {
                    Values[name] = value;
                    FailsOn = null;
                }

                throw Failure();
            }

            Values[name] = value;
        }

        public Task SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Set(name, value);
            return Task.CompletedTask;
        }

        public void Delete(string name)
        {
            if (DeleteFails) throw Failure();
            Values.Remove(name);
        }
    }
}
