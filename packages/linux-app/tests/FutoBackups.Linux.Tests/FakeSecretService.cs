using System.Text;

using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public enum FakePromptAnswer
{
    Approve,
    Dismiss,
    ExitKeyring,
    Ignore,
}

public sealed record FakeSecretServiceOptions
{
    public bool StartsLocked { get; init; }

    public bool HasDefaultCollection { get; init; } = true;

    public FakePromptAnswer PromptAnswer { get; init; } = FakePromptAnswer.Approve;

    public bool RefusesUnlock { get; init; }

    public bool ForgetsSessions { get; init; }

    public int FailingSessionOpens { get; init; }

    public bool WithholdsPromptReply { get; init; }

    public bool HoldsPrompts { get; init; }

    public bool IgnoresDismiss { get; init; }

    public bool HoldsUnlockAfterCreating { get; init; }

    public TimeSpan SearchDelay { get; init; }

    public bool HoldsCreateItem { get; init; }

    public bool HoldsSetSecret { get; init; }

    public bool IgnoresAliasReadsWhileCreating { get; init; }

    public bool RivalCreatesDefaultCollection { get; init; }

    public (string Member, int Call)? WithheldReply { get; init; }

    public (string Member, int Call)? LocksAfter { get; init; }
}

public sealed class FakeSecretService : IPathMethodHandler, IDisposable
{
    public const string NoSessionError = "org.freedesktop.Secret.Error.NoSession";
    public const string LoginCollection = Root + "/collection/login";

    private const string Root = "/org/freedesktop/secrets";
    private const string AliasPrefix = Root + "/aliases/";
    private const string DefaultAlias = "default";
    private const string NoObject = "/";
    private const string IsLockedError = "org.freedesktop.Secret.Error.IsLocked";
    private const string UnknownMethodError = "org.freedesktop.DBus.Error.UnknownMethod";
    private const string FailedError = "org.freedesktop.DBus.Error.Failed";

    private readonly FakeSecretServiceOptions options;
    private readonly Dictionary<string, (Dictionary<string, string> Attributes, byte[] Value)> items = [];
    private readonly HashSet<string> collections = [];
    private readonly Dictionary<string, string> aliases = [];
    private readonly HashSet<string> sessions = [];
    private readonly Dictionary<string, Func<VariantValue>> prompts = [];
    private readonly Dictionary<string, string> creationAliases = [];
    private readonly List<MethodContext> withheldReplies = [];
    private readonly HashSet<MethodContext> pending = [];
    private bool disposed;
    private readonly TaskCompletionSource unlockHeld = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Action? releaseUnlock;
    private Action? releasePrompt;
    private readonly List<string> collectionsCreated = [];
    private readonly TaskCompletionSource promptShown = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource createItemReceived = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource createItemReleased = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource setSecretReceived = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource setSecretReleased = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource dismissRequested = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource replyWithheld = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Dictionary<string, int> calls = [];
    private readonly List<(string Prompt, bool Dismissed, VariantValue Result)> completions = [];
    private int nextObject;
    private int sessionRequests;
    private bool collectionRequested;

    private FakeSecretService(FakeSecretServiceOptions options)
    {
        this.options = options;
        Locked = options.StartsLocked;
        if (options.HasDefaultCollection)
        {
            collections.Add(LoginCollection);
            aliases[DefaultAlias] = LoginCollection;
        }
    }

    public bool Locked { get; private set; }

    public int PromptsShown { get; private set; }

    public int PromptsDismissed { get; private set; }

    public Task PromptShown => promptShown.Task;

    public Task CreateItemReceived => createItemReceived.Task;

    public void ReleaseCreateItem() => createItemReleased.TrySetResult();

    public Task SetSecretReceived => setSecretReceived.Task;

    public void ReleaseSetSecret() => setSecretReleased.TrySetResult();

    public Task DismissRequested => dismissRequested.Task;

    public Task ReplyWithheld => replyWithheld.Task;

    public int SessionsOpened { get; private set; }

    public string Path => Root;

    public bool HandlesChildPaths => true;

    public IReadOnlyCollection<IReadOnlyDictionary<string, string>> StoredAttributes => items.Values.Select(item => (IReadOnlyDictionary<string, string>)item.Attributes).ToList();

    public IReadOnlyCollection<string> ItemPaths => items.Keys.ToList();

    public IReadOnlyList<string> CollectionsCreated => collectionsCreated;

    public IReadOnlyDictionary<string, string> Aliases => aliases;

    public IReadOnlyList<(string Prompt, bool Dismissed, VariantValue Result)> Completions => completions;

    public static Task<FakeSecretService> ServeAsync(DBusConnection connection, FakeSecretServiceOptions? options = null) => Task.Run(async () =>
    {
        var service = new FakeSecretService(options ?? new FakeSecretServiceOptions());
        connection.AddMethodHandler(service);
        await connection.RequestNameAsync(SecretService.ServiceName, RequestNameOptions.Default).ConfigureAwait(false);
        return service;
    });

    public void Lock() => Locked = true;

    public string MakeNewDefaultCollection()
    {
        var collection = Root + "/collection/other";
        collections.Add(collection);
        aliases[DefaultAlias] = collection;
        return collection;
    }

    public void CopyItem(string item, string collection, string value) => items[$"{collection}/{++nextObject}"] = (items[item].Attributes, Encoding.UTF8.GetBytes(value));

    public string SecretOf(string item) => Encoding.UTF8.GetString(items[item].Value);

    public void ForgetSessions() => sessions.Clear();

    public ValueTask HandleMethodAsync(MethodContext context)
    {
        lock (pending)
        {
            if (disposed) return ValueTask.CompletedTask;
            try
            {
                Handle(context);
            }
            catch (Exception error) when (error is not OutOfMemoryException)
            {
                context.ReplyError("org.futo.Tests.Failed", error.ToString());
            }

            return ValueTask.CompletedTask;
        }
    }

    private void Handle(MethodContext context)
    {
        var request = context.Request;
        var path = request.PathAsString ?? string.Empty;
        var member = request.MemberAsString ?? string.Empty;
        calls[member] = calls.GetValueOrDefault(member) + 1;
        if (options.WithheldReply == (member, calls[member]))
        {
            Retain(context);
            replyWithheld.TrySetResult();
            return;
        }

        switch (member)
        {
            case "OpenSession":
                {
                    if (++sessionRequests <= options.FailingSessionOpens)
                    {
                        context.ReplyError(FailedError, "Could not open a session");
                        break;
                    }

                    var opened = $"{Root}/session/{++SessionsOpened}";

                    if (!options.ForgetsSessions)
                    {
                        sessions.Add(opened);
                    }

                    Reply(context, "vo", (ref MessageWriter writer) =>
                    {
                        writer.WriteVariantString(string.Empty);
                        writer.WriteObjectPath(opened);
                    });
                    break;
                }

            case "SearchItems":
                {
                    var reader = request.GetBodyReader();
                    var wanted = ReadAttributes(ref reader);
                    var matches = items.Where(item => wanted.All(pair => item.Value.Attributes.GetValueOrDefault(pair.Key) == pair.Value)).Select(item => item.Key).ToArray();
                    var locked = Locked;
                    if (options.SearchDelay > TimeSpan.Zero)
                    {
                        Retain(context);
                        _ = Task.Delay(options.SearchDelay).ContinueWith(_ => Complete(context, () =>
                            Reply(context, "aoao", (ref MessageWriter writer) =>
                            {
                                WritePaths(ref writer, locked ? [] : matches);
                                WritePaths(ref writer, locked ? matches : []);
                            })), TaskScheduler.Default);
                        break;
                    }

                    Reply(context, "aoao", (ref MessageWriter writer) =>
                    {
                        WritePaths(ref writer, locked ? [] : matches);
                        WritePaths(ref writer, locked ? matches : []);
                    });
                    break;
                }

            case "Unlock":
                {
                    var objects = request.GetBodyReader().ReadArrayOfObjectPath().Select(item => item.ToString()).ToArray();
                    var prompt = Locked && !options.RefusesUnlock ? NewPrompt(() =>
                    {
                        Locked = false;
                        return VariantValue.Array(objects.Select(path => new ObjectPath(path)).ToArray());
                    }) : NoObject;
                    var unlocked = Locked ? [] : objects;
                    if (options.HoldsUnlockAfterCreating && collectionRequested && releaseUnlock is null && !unlockHeld.Task.IsCompleted)
                    {
                        Retain(context);
                        releaseUnlock = () => Complete(context, () =>
                            Reply(context, "aoo", (ref MessageWriter writer) =>
                            {
                                WritePaths(ref writer, unlocked);
                                writer.WriteObjectPath(prompt);
                            }));
                        unlockHeld.TrySetResult();
                        break;
                    }

                    Reply(context, "aoo", (ref MessageWriter writer) =>
                    {
                        WritePaths(ref writer, unlocked);
                        writer.WriteObjectPath(prompt);
                    });
                    break;
                }

            case "Prompt":
                {
                    if (!prompts.Remove(path, out var approve))
                    {
                        context.ReplyUnknownMethodError();
                        break;
                    }

                    if (creationAliases.Remove(path, out var creating) && aliases.ContainsKey(creating) && !Locked)
                    {
                        Reply(context, null, null);
                        break;
                    }

                    PromptsShown++;
                    if (options.HoldsPrompts)
                    {
                        var connection = context.Connection;
                        Retain(context);
                        releasePrompt = () => Complete(context, () =>
                        {
                            Reply(context, null, null);
                            Answer(connection, path, approve);
                        });
                        promptShown.TrySetResult();
                        break;
                    }

                    if (options.WithholdsPromptReply)
                    {
                        Retain(context);
                        withheldReplies.Add(context);
                    }
                    else
                    {
                        Reply(context, null, null);
                    }

                    promptShown.TrySetResult();
                    Answer(context.Connection, path, approve);
                    break;
                }

            case "Dismiss":
                PromptsDismissed++;
                dismissRequested.TrySetResult();
                if (options.IgnoresDismiss)
                {
                    Retain(context);
                    break;
                }


                foreach (var withheld in withheldReplies)
                {
                    Complete(withheld, () => Reply(withheld, null, null));
                }

                withheldReplies.Clear();
                Reply(context, null, null);
                break;

            case "ReadAlias":
                {
                    if (options.IgnoresAliasReadsWhileCreating && collectionRequested)
                    {
                        Retain(context);
                        break;
                    }

                    var alias = request.GetBodyReader().ReadString();
                    Reply(context, "o", (ref MessageWriter writer) => writer.WriteObjectPath(aliases.GetValueOrDefault(alias, NoObject)));
                    break;
                }

            case "CreateCollection":
                {
                    var reader = request.GetBodyReader();
                    reader.ReadDictionaryOfStringToVariantValue();
                    var alias = reader.ReadString();
                    collectionRequested = true;
                    if (options.RivalCreatesDefaultCollection)
                    {
                        collections.Add(LoginCollection);
                        aliases[alias] = LoginCollection;
                    }

                    var prompt = NewPrompt(() =>
                    {
                        var created = $"{Root}/collection/{alias}";
                        collections.Add(created);
                        aliases[alias] = created;
                        collectionsCreated.Add(created);
                        return VariantValue.ObjectPath(new ObjectPath(created));
                    });
                    creationAliases[prompt] = alias;
                    Reply(context, "oo", (ref MessageWriter writer) =>
                    {
                        writer.WriteObjectPath(NoObject);
                        writer.WriteObjectPath(prompt);
                    });
                    break;
                }

            case "CreateItem":
                {
                    if (CollectionAt(path) is not { } collection)
                    {
                        context.ReplyError(UnknownMethodError, "Object does not exist at path");
                        break;
                    }

                    if (Locked)
                    {
                        context.ReplyError(IsLockedError, "Cannot create an item in a locked collection");
                        break;
                    }

                    var reader = request.GetBodyReader();
                    var attributes = new Dictionary<string, string>();
                    var properties = reader.ReadDictionaryStart();
                    while (reader.HasNext(properties))
                    {
                        var name = reader.ReadString();
                        var value = reader.ReadVariantValue();
                        if (name == "org.freedesktop.Secret.Item.Attributes")
                        {
                            attributes = value.GetDictionary<string, string>();
                        }
                    }

                    reader.AlignStruct();
                    var sessionPath = reader.ReadObjectPathAsString();
                    if (!sessions.Contains(sessionPath))
                    {
                        context.ReplyError(NoSessionError, "The session does not exist");
                        break;
                    }

                    reader.ReadArrayOfByte();
                    var secret = reader.ReadArrayOfByte();
                    reader.ReadString();
                    var replace = reader.ReadBool();
                    var existing = replace ? items.FirstOrDefault(item => item.Key.StartsWith(collection + "/", StringComparison.Ordinal) && item.Value.Attributes.Count == attributes.Count && attributes.All(pair => item.Value.Attributes.GetValueOrDefault(pair.Key) == pair.Value)).Key : null;
                    var itemPath = existing ?? $"{collection}/{++nextObject}";
                    if (options.HoldsCreateItem)
                    {
                        createItemReceived.TrySetResult();
                        Retain(context);
                        _ = createItemReleased.Task.ContinueWith(_ => Complete(context, () =>
                        {
                            items[itemPath] = (attributes, secret);
                            Reply(context, "oo", (ref MessageWriter writer) =>
                            {
                                writer.WriteObjectPath(itemPath);
                                writer.WriteObjectPath(NoObject);
                            });
                        }), TaskScheduler.Default);
                        break;
                    }

                    items[itemPath] = (attributes, secret);
                    Reply(context, "oo", (ref MessageWriter writer) =>
                    {
                        writer.WriteObjectPath(itemPath);
                        writer.WriteObjectPath(NoObject);
                    });
                    break;
                }

            case "GetSecret":
                {
                    var sessionPath = request.GetBodyReader().ReadObjectPathAsString();
                    if (Locked)
                    {
                        context.ReplyError(IsLockedError, "Cannot get the secret of a locked item");
                        break;
                    }

                    if (!sessions.Contains(sessionPath))
                    {
                        context.ReplyError(NoSessionError, "The session does not exist");
                        break;
                    }

                    var secret = items[path].Value;
                    Reply(context, "(oayays)", (ref MessageWriter writer) =>
                    {
                        writer.WriteStructureStart();
                        writer.WriteObjectPath(sessionPath);
                        writer.WriteArray(Array.Empty<byte>());
                        writer.WriteArray(secret);
                        writer.WriteString("text/plain");
                    });
                    break;
                }

            case "SetSecret":
                {
                    if (!items.TryGetValue(path, out var item))
                    {
                        context.ReplyError(UnknownMethodError, "Object does not exist at path");
                        break;
                    }

                    if (Locked)
                    {
                        context.ReplyError(IsLockedError, "Cannot set the secret of a locked item");
                        break;
                    }

                    var reader = request.GetBodyReader();
                    reader.AlignStruct();
                    var sessionPath = reader.ReadObjectPathAsString();
                    if (!sessions.Contains(sessionPath))
                    {
                        context.ReplyError(NoSessionError, "The session does not exist");
                        break;
                    }

                    reader.ReadArrayOfByte();
                    var secret = reader.ReadArrayOfByte();
                    reader.ReadString();
                    if (options.HoldsSetSecret)
                    {
                        setSecretReceived.TrySetResult();
                        Retain(context);
                        _ = setSecretReleased.Task.ContinueWith(_ => Complete(context, () =>
                        {
                            items[path] = (item.Attributes, secret);
                            Reply(context, null, null);
                        }), TaskScheduler.Default);
                        break;
                    }

                    items[path] = (item.Attributes, secret);
                    Reply(context, null, null);
                    break;
                }

            case "Delete":
                if (Locked)
                {
                    context.ReplyError(IsLockedError, "Cannot delete a locked item");
                    break;
                }

                items.Remove(path);
                Reply(context, "o", (ref MessageWriter writer) => writer.WriteObjectPath(NoObject));
                break;
            default:
                context.ReplyUnknownMethodError();
                break;
        }

        if (options.LocksAfter == (member, calls[member]))
        {
            Locked = true;
        }
    }

    public Task UnlockHeld => unlockHeld.Task;

    public void ReleaseUnlock() => Interlocked.Exchange(ref releaseUnlock, null)?.Invoke();

    public void ReleasePrompt() => Interlocked.Exchange(ref releasePrompt, null)?.Invoke();

    public void Dispose()
    {
        lock (pending)
        {
            disposed = true;
            if (pending.FirstOrDefault() is { } request)
            {
                request.HandleException(new OperationCanceledException("The fake keyring stopped"), shouldDisconnect: true);
            }

            foreach (var context in pending)
            {
                context.Dispose();
            }

            pending.Clear();
            withheldReplies.Clear();
            releaseUnlock = null;
            releasePrompt = null;
            ReleaseCreateItem();
            ReleaseSetSecret();
        }
    }

    private void Retain(MethodContext context)
    {
        context.DisposesAsynchronously = true;
        pending.Add(context);
    }

    private void Complete(MethodContext context, Action reply)
    {
        lock (pending)
        {
            if (!pending.Remove(context)) return;
            using (context)
            {
                reply();
            }
        }
    }

    private string? CollectionAt(string path)
    {
        if (path.StartsWith(AliasPrefix, StringComparison.Ordinal)) return aliases.GetValueOrDefault(path[AliasPrefix.Length..]);

        return collections.Contains(path) ? path : null;
    }

    private string NewPrompt(Func<VariantValue> approve)
    {
        var prompt = $"{Root}/prompt/{++nextObject}";
        prompts[prompt] = approve;
        return prompt;
    }

    private void Answer(DBusConnection connection, string prompt, Func<VariantValue> approve)
    {
        switch (options.PromptAnswer)
        {
            case FakePromptAnswer.Approve:
                EmitCompleted(connection, prompt, false, approve());
                break;
            case FakePromptAnswer.Dismiss:
                EmitCompleted(connection, prompt, true, VariantValue.String(string.Empty));
                break;
            case FakePromptAnswer.ExitKeyring:
                _ = connection.ReleaseNameAsync(SecretService.ServiceName);
                break;
            case FakePromptAnswer.Ignore:
                break;
        }
    }

    private delegate void BodyWriter(ref MessageWriter writer);

    private static void Reply(MethodContext context, string? signature, BodyWriter? body)
    {
        var writer = context.CreateReplyWriter(signature);
        try
        {
            body?.Invoke(ref writer);
            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private void EmitCompleted(DBusConnection connection, string prompt, bool dismissed, VariantValue result)
    {
        completions.Add((prompt, dismissed, result));
        var writer = connection.GetMessageWriter();
        try
        {
            writer.WriteSignalHeader(null, prompt, "org.freedesktop.Secret.Prompt", "Completed", "bv");
            writer.WriteBool(dismissed);
            writer.WriteVariant(result);
            connection.TrySendMessage(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static Dictionary<string, string> ReadAttributes(ref Reader reader)
    {
        var attributes = new Dictionary<string, string>();
        var end = reader.ReadDictionaryStart();
        while (reader.HasNext(end))
        {
            attributes[reader.ReadString()] = reader.ReadString();
        }

        return attributes;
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
}
