using System.Text.Json;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public class KeyRotationTests
{
    private const string RepositoryId = "repo-1";

    private static readonly string OldPassword = RepositoryKeys.Password(EngineFixture.MasterKey, RepositoryId);

    private sealed class Repository
    {
        private int nextId;
        private bool crashed;

        public Dictionary<string, string> Keys { get; } = [];

        public bool FailRemove { get; set; }

        public bool RejectNewKeys { get; set; }

        public bool FailAdd { get; set; }

        public bool FailVerification { get; set; }

        public string? CrashAfter { get; set; }

        public List<string> PasswordFiles { get; } = [];

        public List<UnixFileMode> PasswordDirectoryModes { get; } = [];

        public Repository(string password) => Add(password);

        public string Add(string password)
        {
            var id = $"key-{++nextId}";
            Keys[id] = password;
            return id;
        }

        public void Restart()
        {
            crashed = false;
            CrashAfter = null;
        }

        public Task<ResticResult> Run(ResticInvocation invocation)
        {
            if (crashed) return Crash();
            var result = Execute(invocation);
            if (string.Join(' ', invocation.Arguments.Take(2)) != CrashAfter) return result;
            crashed = true;
            return Crash();
        }

        private static Task<ResticResult> Crash() => Task.FromException<ResticResult>(new InvalidOperationException("The app stopped."));

        private Task<ResticResult> Execute(ResticInvocation invocation)
        {
            var password = invocation.Environment["RESTIC_PASSWORD"];
            var arguments = invocation.Arguments;
            if (!Keys.ContainsValue(password)) return Result(ResticExitCode.WrongPassword);
            switch (arguments[0], arguments.Count > 1 ? arguments[1] : null)
            {
                case ("key", "list"):
                    return Result(0, JsonSerializer.Serialize(Keys.Select(key => new { id = key.Key, current = key.Value == password })));
                case ("key", "add") when FailAdd:
                    return Result(1, stderr: "Fatal: unable to save key");
                case ("key", "add"):
                    var file = arguments[arguments.ToList().IndexOf("--new-password-file") + 1];
                    PasswordFiles.Add(file);
                    if (!OperatingSystem.IsWindows())
                    {
                        PasswordDirectoryModes.Add(File.GetUnixFileMode(Path.GetDirectoryName(file)!));
                    }

                    var added = File.ReadAllText(file);
                    if (!RejectNewKeys)
                    {
                        Add(added);
                    }

                    return Result(0);
                case ("key", "remove"):
                    if (FailRemove) return Result(1, stderr: "Fatal: unable to remove key");
                    Keys.Remove(arguments[^1]);
                    return Result(0);
                case ("cat", "config") when FailVerification:
                    return Result(1, stderr: "Fatal: unable to open config file");
                default:
                    return Result(0);
            }
        }

        private static Task<ResticResult> Result(int code, string stdout = "", string stderr = "") => Task.FromResult(new ResticResult(code, stdout, stderr));
    }

    private static (EngineFixture Fixture, Repository Repository) Setup(DesktopPlatform? platform = null)
    {
        var fixture = new EngineFixture(Directory.CreateTempSubdirectory().FullName, platform: platform);
        var repository = new Repository(OldPassword);
        fixture.Restic.Handler = (invocation, _, _) => repository.Run(invocation);
        return (fixture, repository);
    }

    [Fact]
    public async Task ChangingTheKeyLeavesOnlyTheNewKeyAndStoresIt()
    {
        var (fixture, repository) = Setup();
        var newKey = RepositoryKeys.GenerateMasterKey();

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.Complete, outcome);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], repository.Keys.Values);
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task TheNewPasswordFileIsDeletedAfterTheKeyIsAdded()
    {
        var (fixture, repository) = Setup();

        await fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken);

        var file = Assert.Single(repository.PasswordFiles);
        Assert.False(File.Exists(file));
        Assert.False(Directory.Exists(Path.GetDirectoryName(file)));
    }

    [Fact]
    public async Task TheNewPasswordFileSitsInAFolderOnlyItsOwnerCanOpen()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows keeps temporary files inside the user's own profile.");
        var (fixture, repository) = Setup();

        await fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, Assert.Single(repository.PasswordDirectoryModes));
    }

    [Fact]
    public async Task WhenTheOldKeyCannotBeRemovedTheChangeReportsItAndTheNextBackupFinishesIt()
    {
        var (fixture, repository) = Setup();
        repository.FailRemove = true;
        var newKey = RepositoryKeys.GenerateMasterKey();

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, outcome);
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Contains(OldPassword, repository.Keys.Values);
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        repository.FailRemove = false;
        var finished = await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.True(finished);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], repository.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task ARejectedNewKeyLeavesTheCurrentKeyInPlace()
    {
        var (fixture, repository) = Setup();
        repository.RejectNewKeys = true;

        var error = await Assert.ThrowsAsync<KeyRotationException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal(KeyRotationError.NewKeyRejected, error.Error);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([OldPassword], repository.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AKeyThatDoesNotOpenTheBackupIsNotReplaced()
    {
        var (fixture, repository) = Setup();
        repository.Keys.Clear();
        repository.Add(RepositoryKeys.Password(RepositoryKeys.GenerateMasterKey(), RepositoryId));

        await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task TheKeyChangeIsJournalledBeforeTheNewKeyIsAdded()
    {
        var (fixture, repository) = Setup();
        bool? journalledWhenAdding = null;
        fixture.Restic.Handler = (invocation, _, _) =>
        {
            if (string.Join(' ', invocation.Arguments.Take(2)) == "key add")
            {
                journalledWhenAdding = fixture.Engine.HasPendingKeyRotation;
            }

            return repository.Run(invocation);
        };

        await fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.True(journalledWhenAdding);
    }

    [Fact]
    public async Task AKeyAddedJustBeforeTheAppStoppedIsRemovedBeforeTheNextBackup()
    {
        var (fixture, repository) = Setup();
        repository.CrashAfter = "key add";

        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal(2, repository.Keys.Count);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        repository.Restart();
        var finished = await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.False(finished);
        Assert.Equal([OldPassword], repository.Keys.Values);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task LinuxCompletesAStagedRotationOnRestartWhetherOrNotTheKeyWasAdded()
    {
        foreach (var alreadyAdded in new[] { false, true })
        {
            var (fixture, repository) = Setup(DesktopPlatform.Linux);
            var newKey = RepositoryKeys.GenerateMasterKey();
            var pending = new PendingKeyRotation(RepositoryId, repository.Keys.Keys.Single(), EngineFixture.MasterKey, newKey, Staged: true);
            fixture.Secrets.Set(SecretKey.PendingKeyRotation, JsonSerializer.Serialize(pending));
            var password = RepositoryKeys.Password(newKey, RepositoryId);
            if (alreadyAdded) repository.Add(password);

            Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
            Assert.True(await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Config, TestContext.Current.CancellationToken));

            Assert.Equal([password], repository.Keys.Values);
            Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
            Assert.False(fixture.Engine.HasPendingKeyRotation);
        }
    }

    [Fact]
    public async Task LinuxWarnsTheUserToKeepBothKeysWhenItCannotCheckOrRollBackAStagedChange()
    {
        var (fixture, repository) = Setup(DesktopPlatform.Linux);
        repository.CrashAfter = "key add";
        var newKey = RepositoryKeys.GenerateMasterKey();

        var error = await Assert.ThrowsAsync<KeyRotationException>(() => fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal(KeyRotationError.RecoveryPending, error.Error);
        Assert.Contains("Keep both recovery keys", error.Message, StringComparison.Ordinal);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.True(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AKeyVerifiedJustBeforeTheAppStoppedIsRemovedByTheNextKeyChange()
    {
        var (fixture, repository) = Setup();
        repository.CrashAfter = "cat config";

        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken));

        repository.Restart();
        var newKey = RepositoryKeys.GenerateMasterKey();
        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.Complete, outcome);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], repository.Keys.Values);
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AFailedVerificationRemovesTheAddedKey()
    {
        var (fixture, repository) = Setup();
        repository.FailVerification = true;

        await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal([OldPassword], repository.Keys.Values);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    private static (EngineFixture Fixture, Repository Futo, Repository S3) SetupBoth(DesktopPlatform? platform = null)
    {
        var fixture = new EngineFixture(Directory.CreateTempSubdirectory().FullName, platform: platform);
        fixture.Secrets.Set(SecretKey.S3SecretAccessKey, "s3-secret");
        var futo = new Repository(OldPassword);
        var s3 = new Repository(RepositoryKeys.Password(EngineFixture.MasterKey, EngineFixture.S3RepositoryId));
        fixture.Restic.Handler = (invocation, _, _) => (invocation.Environment["RESTIC_REPOSITORY"].StartsWith("s3:", StringComparison.Ordinal) ? s3 : futo).Run(invocation);
        return (fixture, futo, s3);
    }

    [Fact]
    public async Task ChangingTheKeyReKeysEveryDestination()
    {
        var (fixture, futo, s3) = SetupBoth();
        var newKey = RepositoryKeys.GenerateMasterKey();

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Both, TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.Complete, outcome);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(newKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task LinuxReKeysEveryDestinationWhenTheAppStoppedAfterTheFirstKeyWasAdded()
    {
        var (fixture, futo, s3) = SetupBoth(DesktopPlatform.Linux);
        var newKey = RepositoryKeys.GenerateMasterKey();
        futo.CrashAfter = "key add";

        var error = await Assert.ThrowsAsync<KeyRotationException>(() => fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(KeyRotationError.RecoveryPending, error.Error);
        Assert.Single(s3.Keys);
        futo.Restart();
        Assert.True(await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(newKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AKeyChangeThatFailsOnOneDestinationSaysWhichAndKeepsTheOldKeyEverywhere()
    {
        var (fixture, futo, s3) = SetupBoth();
        s3.RejectNewKeys = true;
        var s3Keys = s3.Keys.Values.ToList();

        var error = await Assert.ThrowsAsync<DestinationFailedException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(BackupDestination.S3, error.Destination);
        Assert.Equal(KeyRotationError.NewKeyRejected, Assert.IsType<KeyRotationException>(error.InnerException).Error);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([OldPassword], futo.Keys.Values);
        Assert.Equal(s3Keys, s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AnOldKeyLeftOnOneDestinationIsRemovedLater()
    {
        var (fixture, futo, s3) = SetupBoth();
        var newKey = RepositoryKeys.GenerateMasterKey();
        s3.CrashAfter = "key remove";

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Both, TestContext.Current.CancellationToken);
        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, outcome);
        Assert.True(fixture.Engine.HasPendingKeyRotation);
        s3.Restart();
        var finished = await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Both, TestContext.Current.CancellationToken);

        Assert.True(finished);
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(newKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AStoppedFutoBackupIsReKeyedAlongsideS3()
    {
        var (fixture, futo, s3) = SetupBoth();
        var newKey = RepositoryKeys.GenerateMasterKey();

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Both.StoppingFuto(), TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.Complete, outcome);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(newKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task OnlyTheFutoBackupParkedForTheCurrentServerIsReKeyed()
    {
        var (fixture, repository) = Setup();
        var newKey = RepositoryKeys.GenerateMasterKey();
        var config = EngineFixture.Config with
        {
            RepositoryId = null,
            RepositoriesByServer = new Dictionary<string, RememberedRepository>
            {
                [AppConfig.ProductionServerUrl.AbsoluteUri] = new(RepositoryId),
                [AppConfig.DevServerUrl.AbsoluteUri] = new("repo-elsewhere"),
            },
        };
        var repositories = new List<string>();
        fixture.Restic.Handler = (invocation, _, _) =>
        {
            repositories.Add(invocation.Environment["RESTIC_REPOSITORY"]);
            return repository.Run(invocation);
        };

        var outcome = await fixture.Engine.ChangeMasterKeyAsync(newKey, config, TestContext.Current.CancellationToken);

        Assert.Equal(KeyRotationOutcome.Complete, outcome);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], repository.Keys.Values);
        Assert.DoesNotContain(repositories, url => url.Contains("repo-elsewhere", StringComparison.Ordinal));
        Assert.Equal(newKey, fixture.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task AStoppedFutoBackupThatRejectsTheNewKeyIsNamedAndRolledBack()
    {
        var (fixture, futo, s3) = SetupBoth();
        futo.RejectNewKeys = true;

        var error = await Assert.ThrowsAsync<DestinationFailedException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both.StoppingFuto(), TestContext.Current.CancellationToken));

        Assert.Equal(BackupDestination.Futo, error.Destination);
        Assert.Equal(KeyRotationError.NewKeyRejected, Assert.IsType<KeyRotationException>(error.InnerException).Error);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([OldPassword], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(EngineFixture.MasterKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task SignedOutWithAFutoBackupTheKeyIsNotChangedOnS3Alone()
    {
        var (fixture, futo, s3) = SetupBoth();
        fixture.Secrets.Delete(SecretKey.AccessToken);

        var error = await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(EngineError.NotLoggedIn, error.Error);
        Assert.Equal([OldPassword], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(EngineFixture.MasterKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task WhenS3CannotTakeTheNewKeyTheKeyAddedToFutoIsRevokedWithTheOldKey()
    {
        var (fixture, futo, s3) = SetupBoth();
        s3.FailAdd = true;

        var error = await Assert.ThrowsAsync<DestinationFailedException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(BackupDestination.S3, error.Destination);
        Assert.Equal([OldPassword], futo.Keys.Values);
        Assert.Equal([RepositoryKeys.Password(EngineFixture.MasterKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task ARevocationThatFailsIsKeptAndRetriedBeforeTheNextBackup()
    {
        var (fixture, futo, s3) = SetupBoth();
        s3.FailAdd = true;
        futo.FailRemove = true;

        await Assert.ThrowsAsync<DestinationFailedException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both, TestContext.Current.CancellationToken));

        Assert.Equal(2, futo.Keys.Count);
        Assert.True(fixture.Engine.HasPendingKeyRotation);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));

        futo.FailRemove = false;
        await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Both, TestContext.Current.CancellationToken);

        Assert.Equal([OldPassword], futo.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
        Assert.Equal(EngineFixture.MasterKey, fixture.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task AnOldKeyLeftOnS3SurvivesWhileS3IsStoppedAndIsRemovedWhenItIsBack()
    {
        var (fixture, futo, s3) = SetupBoth();
        var newKey = RepositoryKeys.GenerateMasterKey();
        s3.FailRemove = true;
        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, await fixture.Engine.ChangeMasterKeyAsync(newKey, EngineFixture.Both, TestContext.Current.CancellationToken));
        s3.FailRemove = false;
        var stopped = EngineFixture.Both.RemovingS3Storage();

        await fixture.Engine.FinishPendingKeyRotationAsync(stopped, TestContext.Current.CancellationToken);

        Assert.True(fixture.Engine.HasPendingKeyRotation);
        Assert.Equal(2, s3.Keys.Count);
        Assert.Equal([RepositoryKeys.Password(newKey, RepositoryId)], futo.Keys.Values);

        await fixture.Engine.FinishPendingKeyRotationAsync(stopped.UsingS3Storage(EngineFixture.S3Storage), TestContext.Current.CancellationToken);

        Assert.Equal([RepositoryKeys.Password(newKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AnOldKeyLeftOnAStoppedS3IsStillRemovedAfterTheKeyChangesAgain()
    {
        var (fixture, futo, s3) = SetupBoth();
        var firstKey = RepositoryKeys.GenerateMasterKey();
        var secondKey = RepositoryKeys.GenerateMasterKey();
        s3.FailRemove = true;
        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, await fixture.Engine.ChangeMasterKeyAsync(firstKey, EngineFixture.Both, TestContext.Current.CancellationToken));
        s3.FailRemove = false;
        var stopped = EngineFixture.Both.RemovingS3Storage();

        Assert.Equal(KeyRotationOutcome.Complete, await fixture.Engine.ChangeMasterKeyAsync(secondKey, stopped, TestContext.Current.CancellationToken));

        Assert.Equal([RepositoryKeys.Password(secondKey, RepositoryId)], futo.Keys.Values);
        Assert.Equal(2, s3.Keys.Count);
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        var back = stopped.UsingS3Storage(EngineFixture.S3Storage);
        Assert.True(await fixture.Engine.FinishPendingKeyRotationAsync(back, TestContext.Current.CancellationToken));

        Assert.Equal([RepositoryKeys.Password(firstKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);

        Assert.Equal(ExistingBackupUnlock.Unlocked, await fixture.Engine.AdoptCurrentKeyAsync(firstKey, back.For(BackupDestination.S3), TestContext.Current.CancellationToken));

        Assert.Equal([RepositoryKeys.Password(secondKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
    }

    [Fact]
    public async Task AFailedKeyChangeKeepsTheOldKeyLeftOnAStoppedS3ForRemoval()
    {
        var (fixture, futo, s3) = SetupBoth();
        var firstKey = RepositoryKeys.GenerateMasterKey();
        s3.FailRemove = true;
        await fixture.Engine.ChangeMasterKeyAsync(firstKey, EngineFixture.Both, TestContext.Current.CancellationToken);
        s3.FailRemove = false;
        var stopped = EngineFixture.Both.RemovingS3Storage();
        futo.FailVerification = true;

        await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), stopped, TestContext.Current.CancellationToken));

        futo.FailVerification = false;
        Assert.Equal(firstKey, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal([RepositoryKeys.Password(firstKey, RepositoryId)], futo.Keys.Values);
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        Assert.True(await fixture.Engine.FinishPendingKeyRotationAsync(stopped.UsingS3Storage(EngineFixture.S3Storage), TestContext.Current.CancellationToken));

        Assert.Equal([RepositoryKeys.Password(firstKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AnOldKeyLeftOnAForgottenRepositoryIsDropped()
    {
        var (fixture, _, s3) = SetupBoth();
        s3.FailRemove = true;
        await fixture.Engine.ChangeMasterKeyAsync(RepositoryKeys.GenerateMasterKey(), EngineFixture.Both, TestContext.Current.CancellationToken);
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Both.Forgetting(BackupDestination.S3), TestContext.Current.CancellationToken);

        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task ABackupOnAnEarlierKeyTakesTheCurrentKeyOnlyWithTheRightEarlierKey()
    {
        var (fixture, _, s3) = SetupBoth();
        var current = RepositoryKeys.GenerateMasterKey();
        fixture.Secrets.Set(SecretKey.MasterKey, current);
        var view = EngineFixture.Both.For(BackupDestination.S3);

        Assert.Equal(ExistingBackupUnlock.WrongKey, await fixture.Engine.AdoptCurrentKeyAsync(RepositoryKeys.GenerateMasterKey(), view, TestContext.Current.CancellationToken));
        Assert.Equal([RepositoryKeys.Password(EngineFixture.MasterKey, EngineFixture.S3RepositoryId)], s3.Keys.Values);

        Assert.Equal(ExistingBackupUnlock.Unlocked, await fixture.Engine.AdoptCurrentKeyAsync(EngineFixture.MasterKey, view, TestContext.Current.CancellationToken));

        Assert.Equal([RepositoryKeys.Password(current, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.Equal(current, fixture.Secrets.Get(SecretKey.MasterKey));
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public async Task AnEarlierKeyThatCannotBeRemovedIsRemovedLater()
    {
        var (fixture, _, s3) = SetupBoth();
        var current = RepositoryKeys.GenerateMasterKey();
        fixture.Secrets.Set(SecretKey.MasterKey, current);
        s3.FailRemove = true;

        Assert.Equal(ExistingBackupUnlock.Unlocked, await fixture.Engine.AdoptCurrentKeyAsync(EngineFixture.MasterKey, EngineFixture.Both.For(BackupDestination.S3), TestContext.Current.CancellationToken));
        Assert.True(fixture.Engine.HasPendingKeyRotation);

        s3.FailRemove = false;
        await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Both, TestContext.Current.CancellationToken);

        Assert.Equal([RepositoryKeys.Password(current, EngineFixture.S3RepositoryId)], s3.Keys.Values);
        Assert.False(fixture.Engine.HasPendingKeyRotation);
    }

    [Fact]
    public void APendingKeyChangeFromTheReleasedAppReadsAsOneFutoRepository()
    {
        var pending = JsonSerializer.Deserialize<PendingKeyRotation>("""{"RepositoryId":"repo-1","OldKeyId":"key-1","PreviousMasterKey":"old","NewMasterKey":"new","Staged":true}""")!;

        Assert.Equal([new RotatingRepository(BackupDestination.Futo, "repo-1", "key-1")], pending.Repositories);
    }
}
