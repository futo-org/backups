using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Helper;

internal sealed record StartedJob(string Job, string Helper);

internal abstract record JobSignal(string Sender, string Job);

internal sealed record FinishedSignal(string Sender, string Job, HelperBackupResult Result) : JobSignal(Sender, Job);

internal sealed record CleanupSignal(string Sender, string Job, HelperCleanup Report) : JobSignal(Sender, Job);

internal static class HelperWire
{
    public const string FinishedSignature = "iaa{sv}";

    public static FolderProbe[] ReadProbes(Message message, object? state)
    {
        Expect(message, "aa{sv}");
        var reader = message.GetBodyReader();
        return ReadEntries(ref reader).Select(Probe).ToArray();
    }

    public static StartedJob ReadStarted(Message message, object? state)
    {
        Expect(message, "o");
        return new StartedJob(message.GetBodyReader().ReadObjectPathAsString(), message.SenderAsString ?? string.Empty);
    }

    public static JobSignal? ReadJobSignal(Message message, object? state) => message.MemberAsString switch
    {
        "Finished" => ReadFinished(message),
        "Cleanup" => ReadCleanup(message),
        _ => null,
    };

    private static FinishedSignal? ReadFinished(Message message)
    {
        if (message.SignatureAsString != FinishedSignature) return null;
        var reader = message.GetBodyReader();
        var exitCode = reader.ReadInt32();
        var folders = ReadEntries(ref reader).Select(Outcome).ToArray();
        return new FinishedSignal(message.SenderAsString ?? string.Empty, message.PathAsString ?? string.Empty, new HelperBackupResult(exitCode, folders));
    }

    private static CleanupSignal? ReadCleanup(Message message)
    {
        if (message.SignatureAsString != "a{sv}") return null;
        var cleanup = message.GetBodyReader().ReadDictionaryOfStringToVariantValue();
        var units = Entries(cleanup, "units").Select(unit => new HelperCleanupUnit(Text(unit, "path"), Text(unit, "reason"))).ToArray();
        return new CleanupSignal(message.SenderAsString ?? string.Empty, message.PathAsString ?? string.Empty, new HelperCleanup(Text(cleanup, "status"), units));
    }

    private static void Expect(Message message, string signature)
    {
        if (message.SignatureAsString != signature) throw new DBusUnexpectedValueException($"The snapshot helper replied with {message.SignatureAsString} instead of {signature}");
    }

    private static List<Dictionary<string, VariantValue>> ReadEntries(ref Reader reader)
    {
        var entries = new List<Dictionary<string, VariantValue>>();
        var end = reader.ReadArrayStart(DBusType.Array);
        while (reader.HasNext(end))
        {
            entries.Add(reader.ReadDictionaryOfStringToVariantValue());
        }

        return entries;
    }

    private static FolderProbe Probe(Dictionary<string, VariantValue> entry) => new(
        Text(entry, "path"),
        Text(entry, "filesystem"),
        Text(entry, "method"),
        Flag(entry, "snapshot"),
        Text(entry, "reason"),
        Text(entry, "detail"),
        Entries(entry, "nested").Select(Nested).ToArray());

    private static NestedProbe Nested(Dictionary<string, VariantValue> entry) => new(
        Text(entry, "path"),
        Text(entry, "filesystem"),
        Text(entry, "method"),
        Flag(entry, "snapshot"),
        Text(entry, "source"),
        Text(entry, "reason"),
        Text(entry, "detail"));

    private static FolderOutcome Outcome(Dictionary<string, VariantValue> entry) => new(
        Text(entry, "path"),
        Text(entry, "source"),
        Text(entry, "reason"),
        Text(entry, "filesystem"),
        Text(entry, "detail"),
        Flag(entry, "nested"));

    private static string Text(Dictionary<string, VariantValue> entry, string key) =>
        Value(entry, key) is { Type: VariantValueType.String } value ? value.GetString() : string.Empty;

    private static bool Flag(Dictionary<string, VariantValue> entry, string key) =>
        Value(entry, key) is { Type: VariantValueType.Bool } value && value.GetBool();

    private static IEnumerable<Dictionary<string, VariantValue>> Entries(Dictionary<string, VariantValue> entry, string key)
    {
        if (Value(entry, key) is not { Type: VariantValueType.Array } array) return [];
        return array.GetArray<VariantValue>()
            .Select(Unwrap)
            .Where(item => item.Type == VariantValueType.Dictionary && item.KeyType == VariantValueType.String)
            .Select(item => item.GetDictionary<string, VariantValue>());
    }

    private static VariantValue? Value(Dictionary<string, VariantValue> entry, string key) =>
        entry.TryGetValue(key, out var value) ? Unwrap(value) : default(VariantValue?);

    private static VariantValue Unwrap(VariantValue value)
    {
        while (value.Type == VariantValueType.Variant)
        {
            value = value.GetVariantValue();
        }

        return value;
    }
}
