using System.Diagnostics;
using System.Text;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Keyring;

public sealed class SecretPromptDismissedException() : Exception("The keyring prompt was dismissed");

public sealed class SecretLockedException() : Exception("The keyring is locked");

public sealed class SecretCollectionUnavailableException() : Exception("The keyring did not create its default collection");

public sealed class SecretServiceTimeoutException() : Exception("The keyring did not answer in time");

public sealed record SecretServiceTimeouts
{
    public TimeSpan Reply { get; init; } = TimeSpan.FromSeconds(5);

    public TimeSpan UserPrompt { get; init; } = TimeSpan.FromMinutes(5);

    public TimeSpan CollectionPrompt { get; init; } = TimeSpan.FromMinutes(5);
}

public sealed class SecretService(DBusConnection session, SecretServiceTimeouts? timeouts = null) : IDisposable
{
    public const string ServiceName = "org.freedesktop.secrets";

    private const string ServicePath = "/org/freedesktop/secrets";
    private const string DefaultAlias = "default";
    private const string DefaultCollectionLabel = "Default keyring";
    private const string ServiceInterface = "org.freedesktop.Secret.Service";
    private const string CollectionInterface = "org.freedesktop.Secret.Collection";
    private const string ItemInterface = "org.freedesktop.Secret.Item";
    private const string PromptInterface = "org.freedesktop.Secret.Prompt";
    private const string NoObject = "/";
    private const string NoSessionError = "org.freedesktop.Secret.Error.NoSession";
    internal const string IsLockedError = "org.freedesktop.Secret.Error.IsLocked";
    private const ObserverFlags PromptEndings = ObserverFlags.EmitOnOwnerChanged | ObserverFlags.EmitOnConnectionFailed | ObserverFlags.EmitOnConnectionClosed | ObserverFlags.EmitOnReaderFailed;

    private readonly SecretServiceTimeouts timeouts = timeouts ?? new();
    private readonly Lock sessionGate = new();
    private readonly SemaphoreSlim collectionCreation = new(1, 1);
    private Task<string>? sessionTask;

    public void Dispose() => collectionCreation.Dispose();

    public async Task<bool> IsAvailableAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            var running = await ReplyAsync(session.ListServicesAsync, cancellationToken).ConfigureAwait(false);
            if (running.Contains(ServiceName)) return true;
            var activatable = await ReplyAsync(session.ListActivatableServicesAsync, cancellationToken).ConfigureAwait(false);
            return activatable.Contains(ServiceName);
        }
        catch (DBusExceptionBase)
        {
            return false;
        }
    }

    public Task<string?> GetAsync(IReadOnlyDictionary<string, string> attributes, CancellationToken cancellationToken = default) =>
        ReadAsync(attributes, true, cancellationToken);

    internal Task<string?> ObserveAsync(IReadOnlyDictionary<string, string> attributes, CancellationToken cancellationToken) =>
        ReadAsync(attributes, false, cancellationToken);

    private async Task<string?> ReadAsync(IReadOnlyDictionary<string, string> attributes, bool allowUnlock, CancellationToken cancellationToken)
    {
        var (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        if (allowUnlock && unlocked.Length == 0 && locked.Length > 0)
        {
            await UnlockAsync(locked, cancellationToken).ConfigureAwait(false);
            (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        }

        if (unlocked.Length == 0) return locked.Length > 0 ? throw new SecretLockedException() : null;
        var item = unlocked[0];
        var secret = await WhileUnlockedAsync(item, () => WithSessionAsync(sessionObject => CallAsync(
            item,
            ItemInterface,
            "GetSecret",
            "o",
            (ref MessageWriter writer) => writer.WriteObjectPath(sessionObject),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                reader.AlignStruct();
                reader.ReadObjectPath();
                reader.ReadArrayOfByte();
                return reader.ReadArrayOfByte();
            },
            cancellationToken, timeouts.UserPrompt), cancellationToken), cancellationToken, allowUnlock).ConfigureAwait(false);
        return Encoding.UTF8.GetString(secret);
    }

    public async Task SetAsync(string label, IReadOnlyDictionary<string, string> attributes, string value, CancellationToken cancellationToken = default)
    {
        var (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        if (locked.Length > 0)
        {
            await UnlockAsync(locked, cancellationToken).ConfigureAwait(false);
            (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        }

        if (locked.Length > 0) throw new SecretLockedException();
        if (unlocked.Length > 0)
        {
            var stopping = cancellationToken;
            foreach (var item in unlocked)
            {
                await ReplaceSecretAsync(item, value, stopping).ConfigureAwait(false);
                stopping = CancellationToken.None;
            }

            return;
        }

        var collection = await DefaultCollectionAsync(cancellationToken).ConfigureAwait(false);
        await UnlockAsync([collection], cancellationToken).ConfigureAwait(false);
        var prompt = await WhileUnlockedAsync(collection, () => WithSessionAsync(sessionObject => SendOnceAsync(
            collection,
            CollectionInterface,
            "CreateItem",
            "a{sv}(oayays)b",
            (ref MessageWriter writer) =>
            {
                var properties = writer.WriteDictionaryStart();
                writer.WriteDictionaryEntryStart();
                writer.WriteString("org.freedesktop.Secret.Item.Label");
                writer.WriteVariantString(label);
                writer.WriteDictionaryEntryStart();
                writer.WriteString("org.freedesktop.Secret.Item.Attributes");
                writer.WriteSignature("a{ss}");
                WriteAttributes(ref writer, attributes);
                writer.WriteDictionaryEnd(properties);
                writer.WriteStructureStart();
                writer.WriteObjectPath(sessionObject);
                writer.WriteArray(Array.Empty<byte>());
                writer.WriteArray(Encoding.UTF8.GetBytes(value));
                writer.WriteString("text/plain");
                writer.WriteBool(true);
            },
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                reader.ReadObjectPath();
                return reader.ReadObjectPathAsString();
            },
            timeouts.UserPrompt,
            cancellationToken), cancellationToken), cancellationToken).ConfigureAwait(false);
        await CompletePromptAsync(prompt, cancellationToken).ConfigureAwait(false);
    }

    public async Task DeleteAsync(IReadOnlyDictionary<string, string> attributes, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        if (locked.Length > 0)
        {
            await UnlockAsync(locked, cancellationToken).ConfigureAwait(false);
            (unlocked, locked) = await SearchAsync(attributes, cancellationToken).ConfigureAwait(false);
        }

        if (locked.Length > 0) throw new SecretLockedException();
        foreach (var item in unlocked)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var prompt = await WhileUnlockedAsync(item, () => CallAsync(item, ItemInterface, "Delete", null, null, static (message, _) => message.GetBodyReader().ReadObjectPathAsString(), cancellationToken, timeouts.UserPrompt), cancellationToken).ConfigureAwait(false);
            await CompletePromptAsync(prompt, cancellationToken).ConfigureAwait(false);
        }
    }

    private Task ReplaceSecretAsync(string item, string value, CancellationToken cancellationToken) =>
        WhileUnlockedAsync(item, () => WithSessionAsync(sessionObject => SendOnceAsync(
            item,
            ItemInterface,
            "SetSecret",
            "(oayays)",
            (ref MessageWriter writer) =>
            {
                writer.WriteStructureStart();
                writer.WriteObjectPath(sessionObject);
                writer.WriteArray(Array.Empty<byte>());
                writer.WriteArray(Encoding.UTF8.GetBytes(value));
                writer.WriteString("text/plain");
            },
            static (_, _) => true,
            timeouts.UserPrompt,
            cancellationToken), cancellationToken), cancellationToken);

    private Task<(string[] Unlocked, string[] Locked)> SearchAsync(IReadOnlyDictionary<string, string> attributes, CancellationToken cancellationToken) =>
        CallAsync(
            ServicePath,
            ServiceInterface,
            "SearchItems",
            "a{ss}",
            (ref MessageWriter writer) => WriteAttributes(ref writer, attributes),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (ReadPaths(ref reader), ReadPaths(ref reader));
            },
            cancellationToken, timeouts.UserPrompt);

    private async Task<T> WhileUnlockedAsync<T>(string target, Func<Task<T>> call, CancellationToken cancellationToken, bool allowUnlock = true)
    {
        try
        {
            return await call().ConfigureAwait(false);
        }
        catch (DBusErrorReplyException error) when (error.ErrorName == IsLockedError)
        {
            if (!allowUnlock) throw new SecretLockedException();
            await UnlockAsync([target], cancellationToken).ConfigureAwait(false);
        }

        try
        {
            return await call().ConfigureAwait(false);
        }
        catch (DBusErrorReplyException error) when (error.ErrorName == IsLockedError)
        {
            throw new SecretLockedException();
        }
    }

    private async Task UnlockAsync(string[] objects, CancellationToken cancellationToken)
    {
        var prompt = await CallAsync(
            ServicePath,
            ServiceInterface,
            "Unlock",
            "ao",
            (ref MessageWriter writer) => WritePaths(ref writer, objects),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                reader.ReadArrayOfObjectPath();
                return reader.ReadObjectPathAsString();
            },
            cancellationToken, timeouts.UserPrompt).ConfigureAwait(false);
        await CompletePromptAsync(prompt, cancellationToken).ConfigureAwait(false);
    }

    private async Task<string> DefaultCollectionAsync(CancellationToken cancellationToken)
    {
        var collection = await ReadDefaultAliasAsync(cancellationToken).ConfigureAwait(false);
        if (collection != NoObject) return collection;
        await collectionCreation.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            collection = await ReadDefaultAliasAsync(cancellationToken).ConfigureAwait(false);
            return collection == NoObject ? await CreateDefaultCollectionAsync(cancellationToken).ConfigureAwait(false) : collection;
        }
        finally
        {
            collectionCreation.Release();
        }
    }

    private Task<string> ReadDefaultAliasAsync(CancellationToken cancellationToken) =>
        CallAsync(
            ServicePath,
            ServiceInterface,
            "ReadAlias",
            "s",
            (ref MessageWriter writer) => writer.WriteString(DefaultAlias),
            static (message, _) => message.GetBodyReader().ReadObjectPathAsString(),
            cancellationToken);

    private async Task<string> CreateDefaultCollectionAsync(CancellationToken cancellationToken)
    {
        (string collection, string prompt) = await CallAsync(
            ServicePath,
            ServiceInterface,
            "CreateCollection",
            "a{sv}s",
            (ref MessageWriter writer) =>
            {
                var properties = writer.WriteDictionaryStart();
                writer.WriteDictionaryEntryStart();
                writer.WriteString("org.freedesktop.Secret.Collection.Label");
                writer.WriteVariantString(DefaultCollectionLabel);
                writer.WriteDictionaryEnd(properties);
                writer.WriteString(DefaultAlias);
            },
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (reader.ReadObjectPathAsString(), reader.ReadObjectPathAsString());
            },
            cancellationToken, timeouts.UserPrompt).ConfigureAwait(false);
        if (collection != NoObject) return collection;
        return await AwaitCollectionPromptAsync(prompt, cancellationToken).ConfigureAwait(false);
    }

    private async Task<string> AwaitCollectionPromptAsync(string prompt, CancellationToken cancellationToken)
    {
        using var abandon = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var creating = CompletePromptAsync(prompt, abandon.Token);
        try
        {
            var waiting = Stopwatch.StartNew();
            while (await Task.WhenAny(creating, Task.Delay(timeouts.Reply, CancellationToken.None)).ConfigureAwait(false) != creating)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var existing = await PollDefaultAliasAsync(cancellationToken).ConfigureAwait(false);
                if (existing != NoObject) return existing;
                if (waiting.Elapsed >= timeouts.CollectionPrompt) throw new SecretCollectionUnavailableException();
            }

            var created = await creating.ConfigureAwait(false);
            if (created.Type == VariantValueType.ObjectPath && created.GetObjectPathAsString() is var path && path != NoObject) return path;
            var aliased = await PollDefaultAliasAsync(cancellationToken).ConfigureAwait(false);
            return aliased != NoObject ? aliased : throw new SecretCollectionUnavailableException();
        }
        finally
        {
            await abandon.CancelAsync().ConfigureAwait(false);
            await ((Task)creating).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
    }

    private async Task<string> PollDefaultAliasAsync(CancellationToken cancellationToken)
    {
        try
        {
            return await ReadDefaultAliasAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (SecretServiceTimeoutException)
        {
            return NoObject;
        }
    }

    private async Task<T> WithSessionAsync<T>(Func<string, Task<T>> call, CancellationToken cancellationToken)
    {
        var opening = SessionAsync();
        try
        {
            return await call(await opening.WaitAsync(cancellationToken).ConfigureAwait(false)).ConfigureAwait(false);
        }
        catch (DBusErrorReplyException error) when (error.ErrorName == NoSessionError)
        {
            ForgetSession(opening);
            return await call(await SessionAsync().WaitAsync(cancellationToken).ConfigureAwait(false)).ConfigureAwait(false);
        }
    }

    private Task<string> SessionAsync()
    {
        lock (sessionGate)
        {
            if (sessionTask is null || sessionTask.IsFaulted || sessionTask.IsCanceled)
            {
                sessionTask = OpenSessionAsync();
            }

            return sessionTask;
        }
    }

    private void ForgetSession(Task<string> stale)
    {
        lock (sessionGate)
        {
            if (sessionTask == stale)
            {
                sessionTask = null;
            }
        }
    }

    private Task<string> OpenSessionAsync() =>
        CallAsync(
            ServicePath,
            ServiceInterface,
            "OpenSession",
            "sv",
            (ref MessageWriter writer) =>
            {
                writer.WriteString("plain");
                writer.WriteVariantString(string.Empty);
            },
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                reader.ReadVariantValue();
                return reader.ReadObjectPathAsString();
            },
            CancellationToken.None);

    private async Task<VariantValue> CompletePromptAsync(string prompt, CancellationToken cancellationToken)
    {
        if (prompt == NoObject) return default;
        var completed = new TaskCompletionSource<(bool Dismissed, VariantValue Result)>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var watch = await ReplyAsync(() => session.WatchSignalAsync(
            ServiceName,
            prompt,
            PromptInterface,
            "Completed",
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (Dismissed: reader.ReadBool(), Result: reader.ReadVariantValue());
            },
            (Notification<(bool Dismissed, VariantValue Result)> notification) =>
            {
                if (notification.HasValue)
                {
                    completed.TrySetResult(notification.Value);
                }
                else if (notification.IsCompletion)
                {
                    completed.TrySetException(notification.CompletionReason);
                }
            },
            PromptEndings,
            false,
            null).AsTask(), cancellationToken).ConfigureAwait(false);
        using var abandon = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var waiting = Stopwatch.StartNew();
        Task prompting = CallAsync(prompt, PromptInterface, "Prompt", "s", (ref MessageWriter writer) => writer.WriteString(string.Empty), abandon.Token, timeouts.UserPrompt);
        try
        {
            if (await Task.WhenAny(prompting, completed.Task).ConfigureAwait(false) == prompting)
            {
                await prompting.ConfigureAwait(false);
            }

            var left = timeouts.UserPrompt - waiting.Elapsed;
            await WithinAsync(completed.Task, left > TimeSpan.Zero ? left : TimeSpan.Zero, cancellationToken).ConfigureAwait(false);
            var (dismissed, result) = await completed.Task.ConfigureAwait(false);
            if (dismissed) throw new SecretPromptDismissedException();
            return result;
        }
        catch (Exception error) when (error is SecretServiceTimeoutException || (error is OperationCanceledException && cancellationToken.IsCancellationRequested))
        {
            await TryDismissAsync(prompt).ConfigureAwait(false);
            throw;
        }
        finally
        {
            await abandon.CancelAsync().ConfigureAwait(false);
            await prompting.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
    }

    private async Task TryDismissAsync(string prompt)
    {
        try
        {
            await CallAsync(prompt, PromptInterface, "Dismiss", null, null, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or SecretServiceTimeoutException)
        {
        }
    }

    private Task<T> SendOnceAsync<T>(string path, string @interface, string member, string? signature, BodyWriter? body, MessageValueReader<T> reply, TimeSpan limit, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return CallAsync(path, @interface, member, signature, body, reply, CancellationToken.None, limit);
    }

    private Task CallAsync(string path, string @interface, string member, string? signature, BodyWriter? body, CancellationToken cancellationToken, TimeSpan? limit = null) =>
        CallAsync(path, @interface, member, signature, body, static (_, _) => true, cancellationToken, limit);

    private Task<T> CallAsync<T>(string path, string @interface, string member, string? signature, BodyWriter? body, MessageValueReader<T> reply, CancellationToken cancellationToken, TimeSpan? limit = null) =>
        ReplyAsync(() => session.CallMethodAsync(Message(path, @interface, member, signature, body), reply, null), cancellationToken, limit);

    private async Task<T> ReplyAsync<T>(Func<Task<T>> send, CancellationToken cancellationToken, TimeSpan? limit = null)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var pending = send();
        await WithinAsync(pending, limit ?? timeouts.Reply, cancellationToken).ConfigureAwait(false);
        return await pending.ConfigureAwait(false);
    }

    private static async Task WithinAsync(Task pending, TimeSpan limit, CancellationToken cancellationToken)
    {
        try
        {
            await pending.WaitAsync(limit, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (error is TimeoutException or OperationCanceledException)
        {
            if (pending.IsCompleted)
            {
                await pending.ConfigureAwait(false);
                return;
            }

            _ = ReleaseWhenItLandsAsync(pending);
            if (error is TimeoutException) throw new SecretServiceTimeoutException();
            throw;
        }
    }

    private static async Task ReleaseWhenItLandsAsync(Task abandoned)
    {
        await abandoned.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        if (abandoned is Task<IDisposable> { IsCompletedSuccessfully: true } subscribed)
        {
            subscribed.Result.Dispose();
        }
    }

    private delegate void BodyWriter(ref MessageWriter writer);

    private MessageBuffer Message(string path, string @interface, string member, string? signature, BodyWriter? body)
    {
        var writer = session.GetMessageWriter();
        try
        {
            writer.WriteMethodCallHeader(destination: ServiceName, path: path, @interface: @interface, member: member, signature: signature, flags: MessageFlags.None);
            body?.Invoke(ref writer);
            return writer.CreateMessage();
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static void WriteAttributes(ref MessageWriter writer, IReadOnlyDictionary<string, string> attributes)
    {
        var start = writer.WriteDictionaryStart();
        foreach (var (key, value) in attributes)
        {
            writer.WriteDictionaryEntryStart();
            writer.WriteString(key);
            writer.WriteString(value);
        }

        writer.WriteDictionaryEnd(start);
    }

    private static void WritePaths(ref MessageWriter writer, string[] paths)
    {
        var start = writer.WriteArrayStart(DBusType.ObjectPath);
        foreach (var path in paths)
        {
            writer.WriteObjectPath(path);
        }

        writer.WriteArrayEnd(start);
    }

    private static string[] ReadPaths(ref Reader reader) => reader.ReadArrayOfObjectPath().Select(path => path.ToString()).ToArray();
}
