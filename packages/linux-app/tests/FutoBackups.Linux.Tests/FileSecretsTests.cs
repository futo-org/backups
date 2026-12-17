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

    [Fact]
    public void WithoutAKeyringSecretsGoToTheFile()
    {
        var keyring = new DictionarySecrets();
        var file = new FileSecrets(Path.Combine(directory, "secrets.json"));

        var secrets = new PreferredSecrets(false, keyring, file);
        secrets.Set("master-key", "abc");

        Assert.Equal(SecretStorage.File, secrets.Storage);
        Assert.Equal("abc", file.Get("master-key"));
        Assert.Empty(keyring.Values);
    }

    [Fact]
    public void AKeyringThatAppearsLaterTakesOverTheFileSecretsAndTheFileGoes()
    {
        var file = new FileSecrets(Path.Combine(directory, "secrets.json"));
        file.Set("master-key", "abc");
        file.Set("access-token", "token");
        var keyring = new DictionarySecrets();

        var secrets = new PreferredSecrets(true, keyring, file);

        Assert.Equal(SecretStorage.Keyring, secrets.Storage);
        Assert.Equal("abc", secrets.Get("master-key"));
        Assert.Equal("token", keyring.Values["access-token"]);
        Assert.False(File.Exists(file.FilePath));
    }

    private sealed class DictionarySecrets : INamedSecrets
    {
        public Dictionary<string, string> Values { get; } = [];

        public string? Get(string name) => Values.GetValueOrDefault(name);

        public void Set(string name, string value) => Values[name] = value;

        public void Delete(string name) => Values.Remove(name);
    }
}
