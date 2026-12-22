using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public enum SecretOperation
{
    Get,
    Set,
    Delete,
}

public sealed class KeyringSecretsTests
{
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(10);

    private static readonly SecretServiceTimeouts ShortReply = new() { Reply = TimeSpan.FromMilliseconds(250) };

    private static readonly SecretServiceTimeouts NothingAnswers = new() { Reply = TimeSpan.FromMilliseconds(250), UserPrompt = TimeSpan.FromMilliseconds(250) };

    private static readonly SecretServiceTimeouts PatientReply = new() { Reply = TimeSpan.FromMinutes(1) };

    [Fact]
    public async Task SecretsRoundTripAndReplaceTheirOwnItem()
    {
        await using var keyring = await Keyring.StartAsync();

        await OffTestThread(() => keyring.Secrets.Set("master-key", "0123abcd"));
        var stored = await OffTestThread(() => keyring.Secrets.Get("master-key"));
        await OffTestThread(() => keyring.Secrets.Set("master-key", "replaced"));

        Assert.Equal("0123abcd", stored);
        Assert.Equal("replaced", await OffTestThread(() => keyring.Secrets.Get("master-key")));
        var attributes = Assert.Single(keyring.Fake.StoredAttributes);
        Assert.Equal("org.futo.Backups.Secret", attributes["xdg:schema"]);
        Assert.Equal("org.futo.Backups", attributes["application"]);
        Assert.Equal("master-key", attributes["key"]);
    }

    [Fact]
    public async Task DeletingRemovesTheItem()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("access-token", "token"));

        await OffTestThread(() => keyring.Secrets.Delete("access-token"));

        Assert.Null(await OffTestThread(() => keyring.Secrets.Get("access-token")));
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ObservingTheTokenNeverAsksToUnlockTheKeyring(bool locksDuringRead)
    {
        await using var keyring = await Keyring.StartAsync(new() { LocksAfter = locksDuringRead ? ("SearchItems", 2) : null });
        await OffTestThread(() => keyring.Secrets.Set("access-token", "synthetic"));
        if (!locksDuringRead) keyring.Fake.Lock();

        for (var i = 0; i < 3; i++)
        {
            await Assert.ThrowsAsync<SecretLockedException>(() => OffTestThread(() => keyring.Secrets.Observe("access-token")));
        }

        Assert.True(keyring.Fake.Locked);
        Assert.Equal(0, keyring.Fake.PromptsShown);
        Assert.Equal("synthetic", await OffTestThread(() => keyring.Secrets.Get("access-token")));
        Assert.Equal(1, keyring.Fake.PromptsShown);
        Assert.Equal("synthetic", await OffTestThread(() => keyring.Secrets.Observe("access-token")));
        Assert.Null(await OffTestThread(() => keyring.Secrets.Observe("missing")));
    }

    [Fact]
    public async Task ALockedKeyringIsUnlockedThroughItsPromptFirst()
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true });

        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));

        Assert.Equal(1, keyring.Fake.PromptsShown);
        var completion = Assert.Single(keyring.Fake.Completions);
        Assert.False(completion.Dismissed);
        Assert.Equal(VariantValueType.Array, completion.Result.Type);
        Assert.Equal(VariantValueType.ObjectPath, completion.Result.ItemType);
        Assert.Equal([FakeSecretService.LoginCollection], completion.Result.GetArray<string>());
        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task APromptWhoseKeyringExitsFailsInsteadOfHanging(bool withholdsPromptReply)
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, PromptAnswer = FakePromptAnswer.ExitKeyring, WithholdsPromptReply = withholdsPromptReply }, PatientReply);

        await Assert.ThrowsAsync<DBusOwnerChangedException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        Assert.Equal(1, keyring.Fake.PromptsShown);
    }

    [Fact]
    public async Task APromptNobodyAnswersIsDismissedAfterTheUserPromptLimit()
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, PromptAnswer = FakePromptAnswer.Ignore }, PatientReply with { UserPrompt = TimeSpan.FromMilliseconds(250) });

        await Assert.ThrowsAsync<SecretServiceTimeoutException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        Assert.Equal(1, keyring.Fake.PromptsShown);
        Assert.Equal(1, keyring.Fake.PromptsDismissed);
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Theory]
    [InlineData("SearchItems", 2, false, true, SecretOperation.Get)]
    [InlineData("SearchItems", 1, false, true, SecretOperation.Set)]
    [InlineData("GetSecret", 1, false, true, SecretOperation.Get)]
    [InlineData("ReadAlias", 1, false, true, SecretOperation.Set)]
    [InlineData("ReadAlias", 2, false, false, SecretOperation.Set)]
    [InlineData("CreateCollection", 1, false, false, SecretOperation.Set)]
    [InlineData("Unlock", 1, true, true, SecretOperation.Set)]
    [InlineData("Prompt", 1, true, true, SecretOperation.Set)]
    [InlineData("OpenSession", 1, false, true, SecretOperation.Set)]
    [InlineData("CreateItem", 1, false, true, SecretOperation.Set)]
    [InlineData("Delete", 1, false, true, SecretOperation.Delete)]
    public async Task AKeyringCallThatIsNeverAnsweredTimesOut(string member, int call, bool startsLocked, bool hasDefaultCollection, SecretOperation operation)
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = startsLocked, HasDefaultCollection = hasDefaultCollection, WithheldReply = (member, call) }, NothingAnswers);
        if (operation != SecretOperation.Set)
        {
            await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        }

        await Assert.ThrowsAsync<SecretServiceTimeoutException>(() => OffTestThread(() => Perform(keyring.Secrets, operation)));

        Assert.True(keyring.Fake.ReplyWithheld.IsCompleted);
    }

    [Fact]
    public async Task AnUnansweredAliasReadDoesNotHoldUpTheNextSaveCreatingTheCollection()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, WithheldReply = ("ReadAlias", 2) }, ShortReply);
        var first = OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        await keyring.Fake.ReplyWithheld.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        var second = OffTestThread(() => keyring.Secrets.Set("access-token", "token"));

        await Assert.ThrowsAsync<SecretServiceTimeoutException>(() => first);
        await second;
        Assert.Single(keyring.Fake.CollectionsCreated);
        Assert.Equal("token", await OffTestThread(() => keyring.Secrets.Get("access-token")));
    }

    [Fact]
    public async Task AnAliasReadAfterAnAbandonedCollectionPromptTimesOut()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, PromptAnswer = FakePromptAnswer.Ignore, IgnoresAliasReadsWhileCreating = true }, ShortReply with { CollectionPrompt = TimeSpan.FromMilliseconds(500) });
        await Assert.ThrowsAsync<SecretCollectionUnavailableException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        await Assert.ThrowsAsync<SecretServiceTimeoutException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task GivingUpOnAnUnansweredPromptDismissesIt(bool withholdsPromptReply)
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, PromptAnswer = FakePromptAnswer.Ignore, WithholdsPromptReply = withholdsPromptReply });
        using var giveUp = new CancellationTokenSource();
        var saving = Task.Run(() => keyring.Service.SetAsync("FUTO Backups (master-key)", new Dictionary<string, string> { ["key"] = "master-key" }, "abc", giveUp.Token), TestContext.Current.CancellationToken);
        await keyring.Fake.PromptShown.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await giveUp.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => saving.WaitAsync(Deadline, TestContext.Current.CancellationToken));
        Assert.Equal(1, keyring.Fake.PromptsDismissed);
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Fact]
    public async Task CancellingABackgroundSaveDismissesItsPromptWithoutHoldingUpTheCaller()
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, PromptAnswer = FakePromptAnswer.Ignore });
        var unused = Path.Combine(Path.GetTempPath(), $"futo-unused-{Guid.NewGuid():N}");
        var preferred = new PreferredSecrets(true, keyring.Secrets, new FileSecrets(Path.Combine(unused, "secrets.json")), new FileSecrets(Path.Combine(unused, "keyring-leftovers.json")));
        using var giveUp = new CancellationTokenSource();

        var saving = preferred.SetAsync("access-token", "token", giveUp.Token);
        await keyring.Fake.PromptShown.WaitAsync(Deadline, TestContext.Current.CancellationToken);
        Assert.False(saving.IsCompleted);
        await giveUp.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => saving.WaitAsync(Deadline, TestContext.Current.CancellationToken));
        Assert.Equal(1, keyring.Fake.PromptsDismissed);
        Assert.Empty(keyring.Fake.StoredAttributes);
        Assert.Equal(SecretStorage.Keyring, preferred.Storage);
    }

    [Fact]
    public async Task CancellingASaveAfterItsItemWasSentWaitsUntilTheKeyringHasStoredIt()
    {
        await using var keyring = await Keyring.StartAsync(new() { HoldsCreateItem = true });
        using var giveUp = new CancellationTokenSource();
        var saving = Task.Run(() => keyring.Secrets.SetAsync("access-token", "token", giveUp.Token), TestContext.Current.CancellationToken);
        await keyring.Fake.CreateItemReceived.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await giveUp.CancelAsync();
        await Assert.ThrowsAsync<TimeoutException>(() => saving.WaitAsync(TimeSpan.FromMilliseconds(300), TestContext.Current.CancellationToken));
        Assert.Empty(keyring.Fake.StoredAttributes);
        keyring.Fake.ReleaseCreateItem();
        await saving.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        Assert.Single(keyring.Fake.StoredAttributes);
    }

    [Fact]
    public async Task CancellingAnUpdateAfterItsSecretWasSentStillStoresItInEveryCopy()
    {
        await using var keyring = await Keyring.StartAsync(new() { HoldsSetSecret = true });
        await OffTestThread(() => keyring.Secrets.Set("access-token", "old"));
        keyring.Fake.CopyItem(Assert.Single(keyring.Fake.ItemPaths), keyring.Fake.MakeNewDefaultCollection(), "old");
        using var giveUp = new CancellationTokenSource();
        var saving = Task.Run(() => keyring.Secrets.SetAsync("access-token", "new", giveUp.Token), TestContext.Current.CancellationToken);
        await keyring.Fake.SetSecretReceived.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await giveUp.CancelAsync();
        await Assert.ThrowsAsync<TimeoutException>(() => saving.WaitAsync(TimeSpan.FromMilliseconds(300), TestContext.Current.CancellationToken));
        Assert.Equal("old", await OffTestThread(() => keyring.Secrets.Get("access-token")));
        keyring.Fake.ReleaseSetSecret();
        await saving.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        Assert.Equal(2, keyring.Fake.ItemPaths.Count);
        Assert.All(keyring.Fake.ItemPaths, item => Assert.Equal("new", keyring.Fake.SecretOf(item)));
    }

    [Fact]
    public async Task GivingUpReturnsWhenTheKeyringNeverAnswersTheDismissal()
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, PromptAnswer = FakePromptAnswer.Ignore, IgnoresDismiss = true }, new() { Reply = TimeSpan.FromSeconds(2), UserPrompt = TimeSpan.FromMinutes(1) });
        using var giveUp = new CancellationTokenSource();
        var saving = Task.Run(() => keyring.Service.SetAsync("FUTO Backups (master-key)", new Dictionary<string, string> { ["key"] = "master-key" }, "abc", giveUp.Token), TestContext.Current.CancellationToken);
        await keyring.Fake.PromptShown.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await giveUp.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => saving.WaitAsync(Deadline, TestContext.Current.CancellationToken));
        await keyring.Fake.DismissRequested.WaitAsync(Deadline, TestContext.Current.CancellationToken);
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Fact]
    public async Task AKeyringThatHoldsTheSearchWhileTheUserUnlocksItIsWaitedFor()
    {
        await using var keyring = await Keyring.StartAsync(new() { SearchDelay = TimeSpan.FromMilliseconds(600) }, new() { Reply = TimeSpan.FromMilliseconds(150), UserPrompt = TimeSpan.FromMinutes(1) });
        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));

        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task DeletingFromALockedKeyringUnlocksItFirst()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("access-token", "token"));
        keyring.Fake.Lock();
        var items = keyring.Fake.ItemPaths;

        await OffTestThread(() => keyring.Secrets.Delete("access-token"));

        Assert.Equal(1, keyring.Fake.PromptsShown);
        var completion = Assert.Single(keyring.Fake.Completions);
        Assert.Equal(VariantValueType.Array, completion.Result.Type);
        Assert.Equal(VariantValueType.ObjectPath, completion.Result.ItemType);
        Assert.Equal(items, completion.Result.GetArray<string>());
        Assert.Empty(keyring.Fake.StoredAttributes);
        Assert.Null(await OffTestThread(() => keyring.Secrets.Get("access-token")));
    }

    [Fact]
    public async Task ACancelledDeleteKeepsTheItem()
    {
        await using var keyring = await Keyring.StartAsync();
        var attributes = new Dictionary<string, string> { ["key"] = "access-token" };
        await Task.Run(() => keyring.Service.SetAsync("FUTO Backups (access-token)", attributes, "token"), TestContext.Current.CancellationToken).WaitAsync(Deadline, TestContext.Current.CancellationToken);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Task.Run(() => keyring.Service.DeleteAsync(attributes, cancelled.Token), TestContext.Current.CancellationToken).WaitAsync(Deadline, TestContext.Current.CancellationToken));

        Assert.Single(keyring.Fake.StoredAttributes);
    }

    [Theory]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Delete, false)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Delete, false)]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Get, false)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Get, false)]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Set, false)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Set, false)]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Delete, true)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Delete, true)]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Get, true)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Get, true)]
    [InlineData(FakePromptAnswer.Dismiss, false, typeof(SecretPromptDismissedException), SecretOperation.Set, true)]
    [InlineData(FakePromptAnswer.Approve, true, typeof(SecretLockedException), SecretOperation.Set, true)]
    public async Task AnItemThatStaysLockedIsKeptAndNotReportedMissing(FakePromptAnswer answer, bool refusesUnlock, Type failure, SecretOperation operation, bool locksAfterTheSearch)
    {
        await using var keyring = await Keyring.StartAsync(new() { PromptAnswer = answer, RefusesUnlock = refusesUnlock, LocksAfter = locksAfterTheSearch ? ("SearchItems", 2) : null });
        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        if (!locksAfterTheSearch)
        {
            keyring.Fake.Lock();
        }

        await Assert.ThrowsAsync(failure, () => OffTestThread(() => Perform(keyring.Secrets, operation)));

        Assert.Single(keyring.Fake.StoredAttributes);
        Assert.Null(await OffTestThread(() => keyring.Secrets.Get("access-token")));
    }

    [Theory]
    [InlineData("SearchItems", 2, SecretOperation.Get, "abc", "abc")]
    [InlineData("Unlock", 1, SecretOperation.Set, null, "abc")]
    [InlineData("SearchItems", 2, SecretOperation.Delete, null, null)]
    public async Task AKeyringThatLocksAgainBeforeTheItemIsUsedIsUnlockedOnceMore(string locksAfter, int call, SecretOperation operation, string? returned, string? stored)
    {
        await using var keyring = await Keyring.StartAsync(new() { LocksAfter = (locksAfter, call) });
        if (operation != SecretOperation.Set)
        {
            await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        }

        var result = await OffTestThread(() => Perform(keyring.Secrets, operation));

        Assert.Equal(returned, result);
        Assert.Equal(1, keyring.Fake.PromptsShown);
        Assert.Equal(stored, await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task APromptReplyThatLandsLateLeavesOnlyTheRestOfTheUserPromptLimit()
    {
        var limit = TimeSpan.FromSeconds(1);
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, HoldsPrompts = true, PromptAnswer = FakePromptAnswer.Ignore }, PatientReply with { UserPrompt = limit });
        var saving = OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        await keyring.Fake.PromptShown.WaitAsync(Deadline, TestContext.Current.CancellationToken);
        await Task.Delay(limit * 0.75, TestContext.Current.CancellationToken);

        keyring.Fake.ReleasePrompt();

        await Assert.ThrowsAsync<SecretServiceTimeoutException>(() => saving.WaitAsync(limit * 0.9, TestContext.Current.CancellationToken));
        Assert.Equal(1, keyring.Fake.PromptsDismissed);
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Fact]
    public async Task AKeyringThatHoldsThePromptReplyWhileTheUserAnswersIsWaitedFor()
    {
        await using var keyring = await Keyring.StartAsync(new() { StartsLocked = true, HoldsPrompts = true }, ShortReply);
        var saving = OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        await keyring.Fake.PromptShown.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await Task.WhenAny(keyring.Fake.DismissRequested, Task.Delay(ShortReply.Reply * 4, TestContext.Current.CancellationToken));
        keyring.Fake.ReleasePrompt();
        await saving;

        Assert.Equal(0, keyring.Fake.PromptsDismissed);
        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task SavingCreatesTheDefaultCollectionWhenTheKeyringHasNone()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false });

        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));
        await OffTestThread(() => keyring.Secrets.Set("access-token", "token"));

        var collection = Assert.Single(keyring.Fake.CollectionsCreated);
        Assert.Equal(collection, keyring.Fake.Aliases["default"]);
        Assert.Equal(1, keyring.Fake.PromptsShown);
        var completion = Assert.Single(keyring.Fake.Completions);
        Assert.Equal(VariantValueType.ObjectPath, completion.Result.Type);
        Assert.Equal(collection, completion.Result.GetObjectPathAsString());
        Assert.All(keyring.Fake.ItemPaths, item => Assert.StartsWith(collection + "/", item, StringComparison.Ordinal));
        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task ConcurrentFirstSavesCreateTheDefaultCollectionOnce()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false });

        await Task.WhenAll(Enumerable.Range(0, 4).Select(index => OffTestThread(() => keyring.Secrets.Set($"key-{index}", "abc"))));

        Assert.Single(keyring.Fake.CollectionsCreated);
        Assert.Equal(1, keyring.Fake.PromptsShown);
        Assert.Equal(4, keyring.Fake.StoredAttributes.Count);
    }

    [Fact]
    public async Task ADismissedCollectionPromptFailsTheSave()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, PromptAnswer = FakePromptAnswer.Dismiss });

        await Assert.ThrowsAsync<SecretPromptDismissedException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        Assert.Empty(keyring.Fake.CollectionsCreated);
        Assert.Empty(keyring.Fake.StoredAttributes);
        var completion = Assert.Single(keyring.Fake.Completions);
        Assert.True(completion.Dismissed);
        Assert.Equal(VariantValueType.String, completion.Result.Type);
        Assert.Equal(string.Empty, completion.Result.GetString());
    }

    [Fact]
    public async Task SavingUsesTheDefaultCollectionARivalCreatedWhileOursWasPrompting()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, RivalCreatesDefaultCollection = true }, ShortReply with { CollectionPrompt = TimeSpan.FromMinutes(1) });

        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));

        var rival = keyring.Fake.Aliases["default"];
        Assert.Empty(keyring.Fake.CollectionsCreated);
        Assert.StartsWith(rival + "/", Assert.Single(keyring.Fake.ItemPaths), StringComparison.Ordinal);
        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task SavingAfterTheDefaultCollectionChangesUpdatesTheExistingItem()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("master-key", "old"));
        keyring.Fake.MakeNewDefaultCollection();

        await OffTestThread(() => keyring.Secrets.Set("master-key", "new"));

        Assert.Equal("new", await OffTestThread(() => keyring.Secrets.Get("master-key")));
        Assert.StartsWith(FakeSecretService.LoginCollection + "/", Assert.Single(keyring.Fake.ItemPaths), StringComparison.Ordinal);
    }

    [Fact]
    public async Task SavingOverALockedItemOutsideTheDefaultCollectionUnlocksItOnce()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("master-key", "old"));
        keyring.Fake.MakeNewDefaultCollection();
        keyring.Fake.Lock();

        await OffTestThread(() => keyring.Secrets.Set("master-key", "new"));

        Assert.Equal(1, keyring.Fake.PromptsShown);
        Assert.StartsWith(FakeSecretService.LoginCollection + "/", Assert.Single(keyring.Fake.ItemPaths), StringComparison.Ordinal);
        Assert.Equal("new", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task SavingUpdatesEveryCopyOfTheItemAndDeletesNone()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("master-key", "old"));
        keyring.Fake.CopyItem(Assert.Single(keyring.Fake.ItemPaths), keyring.Fake.MakeNewDefaultCollection(), "stale");

        await OffTestThread(() => keyring.Secrets.Set("master-key", "new"));

        Assert.Equal(2, keyring.Fake.ItemPaths.Count);
        Assert.All(keyring.Fake.ItemPaths, item => Assert.Equal("new", keyring.Fake.SecretOf(item)));
        Assert.Equal("new", await OffTestThread(() => keyring.Secrets.Get("master-key")));
    }

    [Fact]
    public async Task CancellingWhileARivalCollectionIsAdoptedStoresNothing()
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, RivalCreatesDefaultCollection = true, IgnoresDismiss = true, HoldsUnlockAfterCreating = true }, new() { Reply = TimeSpan.FromSeconds(1), CollectionPrompt = TimeSpan.FromMinutes(1) });
        using var giveUp = new CancellationTokenSource();
        var saving = Task.Run(() => keyring.Service.SetAsync("FUTO Backups (master-key)", new Dictionary<string, string> { ["key"] = "master-key" }, "abc", giveUp.Token), TestContext.Current.CancellationToken);
        await keyring.Fake.UnlockHeld.WaitAsync(Deadline, TestContext.Current.CancellationToken);

        await giveUp.CancelAsync();
        keyring.Fake.ReleaseUnlock();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => saving.WaitAsync(Deadline, TestContext.Current.CancellationToken));
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ACollectionPromptThatNeverCompletesFailsTheSave(bool ignoresAliasReads)
    {
        await using var keyring = await Keyring.StartAsync(new() { HasDefaultCollection = false, PromptAnswer = FakePromptAnswer.Ignore, IgnoresAliasReadsWhileCreating = ignoresAliasReads }, ShortReply with { CollectionPrompt = TimeSpan.FromMilliseconds(500) });

        await Assert.ThrowsAsync<SecretCollectionUnavailableException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        await keyring.Fake.DismissRequested.WaitAsync(Deadline, TestContext.Current.CancellationToken);
        Assert.Empty(keyring.Fake.CollectionsCreated);
        Assert.Empty(keyring.Fake.StoredAttributes);
    }

    [Fact]
    public async Task AKeyringRestartIsSurvivedByReopeningTheSession()
    {
        await using var keyring = await Keyring.StartAsync();
        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));

        keyring.Fake.ForgetSessions();
        var stored = await OffTestThread(() => keyring.Secrets.Get("master-key"));
        keyring.Fake.ForgetSessions();
        await OffTestThread(() => keyring.Secrets.Set("master-key", "replaced"));

        Assert.Equal("abc", stored);
        Assert.Equal("replaced", await OffTestThread(() => keyring.Secrets.Get("master-key")));
        Assert.Equal(3, keyring.Fake.SessionsOpened);
    }

    [Fact]
    public async Task ConcurrentFirstCallsShareOneSession()
    {
        await using var keyring = await Keyring.StartAsync();

        await Task.WhenAll(Enumerable.Range(0, 8).Select(index => OffTestThread(() => keyring.Secrets.Set($"key-{index}", "abc"))));

        Assert.Equal(1, keyring.Fake.SessionsOpened);
        Assert.Equal(8, keyring.Fake.StoredAttributes.Count);
    }

    [Fact]
    public async Task APersistentNoSessionIsReportedNotLooped()
    {
        await using var keyring = await Keyring.StartAsync(new() { ForgetsSessions = true });

        var error = await Assert.ThrowsAsync<DBusErrorReplyException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));

        Assert.Equal(FakeSecretService.NoSessionError, error.ErrorName);
        Assert.Equal(2, keyring.Fake.SessionsOpened);
    }

    [Fact]
    public async Task AFailedSessionOpenIsNotKept()
    {
        await using var keyring = await Keyring.StartAsync(new() { FailingSessionOpens = 1 });

        await Assert.ThrowsAsync<DBusErrorReplyException>(() => OffTestThread(() => keyring.Secrets.Set("master-key", "abc")));
        await OffTestThread(() => keyring.Secrets.Set("master-key", "abc"));

        Assert.Equal("abc", await OffTestThread(() => keyring.Secrets.Get("master-key")));
        Assert.Equal(1, keyring.Fake.SessionsOpened);
    }

    [Fact]
    public async Task TheServiceIsAvailableOnlyWhenSomethingOwnsItsName()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        using var service = new SecretService(client);
        var before = await service.IsAvailableAsync(TestContext.Current.CancellationToken);
        using var server = await bus.ConnectAsync();
        using var fake = await FakeSecretService.ServeAsync(server);

        Assert.False(before);
        Assert.True(await service.IsAvailableAsync(TestContext.Current.CancellationToken));
    }

    private static Task<T> OffTestThread<T>(Func<T> call) => Task.Run(call).WaitAsync(Deadline);

    private static string? Perform(KeyringSecrets secrets, SecretOperation operation)
    {
        switch (operation)
        {
            case SecretOperation.Get:
                return secrets.Get("master-key");
            case SecretOperation.Set:
                secrets.Set("master-key", "abc");
                break;
            case SecretOperation.Delete:
                secrets.Delete("master-key");
                break;
        }

        return null;
    }

    private static Task OffTestThread(Action call) => Task.Run(call).WaitAsync(Deadline);

    private sealed class Keyring : IAsyncDisposable
    {
        private readonly PrivateBus bus;
        private readonly DBusConnection server;
        private readonly DBusConnection client;

        private Keyring(PrivateBus bus, DBusConnection server, DBusConnection client, FakeSecretService fake, SecretServiceTimeouts? timeouts)
        {
            this.bus = bus;
            this.server = server;
            this.client = client;
            Fake = fake;
            Service = new SecretService(client, timeouts);
            Secrets = new KeyringSecrets(Service, "org.futo.Backups");
        }

        public FakeSecretService Fake { get; }

        public SecretService Service { get; }

        public KeyringSecrets Secrets { get; }

        public static async Task<Keyring> StartAsync(FakeSecretServiceOptions? options = null, SecretServiceTimeouts? timeouts = null)
        {
            Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
            var bus = await PrivateBus.StartAsync();
            DBusConnection? server = null;
            DBusConnection? client = null;
            FakeSecretService? fake = null;
            try
            {
                server = await bus.ConnectAsync();
                fake = await FakeSecretService.ServeAsync(server, options);
                client = await bus.ConnectAsync();
                return new Keyring(bus, server, client, fake, timeouts);
            }
            catch
            {
                client?.Dispose();
                fake?.Dispose();
                server?.Dispose();
                await bus.DisposeAsync();
                throw;
            }
        }

        public async ValueTask DisposeAsync()
        {
            Service.Dispose();
            client.Dispose();
            Fake.Dispose();
            server.Dispose();
            await bus.DisposeAsync();
        }
    }
}
