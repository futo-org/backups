using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

using FutoBackups.Core.State;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

var fixtures = args[0];
JsonNode Read(string name) => JsonNode.Parse(File.ReadAllText(Path.Combine(fixtures, name)))!;
string[] Column(JsonNode rows) => [.. rows.AsArray().Select(row => row![0]!.GetValue<string>())];
JsonArray Strings(IEnumerable<string?> values) => [.. values.Select(value => (JsonNode?)value)];

var paths = Column(Read("exclude.json"));
var redaction = Read("redaction.json");
var redactor = new PathRedactor(Convert.FromHexString(redaction["key"]!.GetValue<string>()));
var lines = Column(redaction["lines"]!);

string? Redact(string line)
{
    try
    {
        return redactor.Redact(line);
    }
    catch (ArgumentException)
    {
        return null;
    }
}

IReadOnlyList<string>[] commands =
[
    ResticCli.Version().ToInvocation().Arguments,
    ResticCli.CatConfig().Option("rest.connections=4").CacheDir("/cache").ToInvocation().Arguments,
    ResticCli.Backup().Option("rest.connections=4").CacheDir("/cache").Host("h").GroupBy("host").ExcludeCaches().Tag("a", "b")
        .Exclude("*.tmp").PackSize(16).WalkConcurrency(null).ReadConcurrency(2).AddFile("/a", "-b").ToInvocation().Arguments,
    ResticCli.KeyRemove().Key("abc").ToInvocation().Arguments,
];

var output = new JsonObject
{
    ["connections"] = new JsonArray([.. Read("connections-math.json").AsArray().Select(row =>
        ConnectionsMath.TryEvaluate(row![0]!.GetValue<string>(), row[1]!.GetValue<int>(), out var connections) ? (JsonNode?)connections : null)]),
    ["unixPatterns"] = Strings(paths.Select(path => Exclusions.PatternForPath(path, PathStyle.Unix))),
    ["windowsPatterns"] = Strings(paths.Select(path => Exclusions.PatternForPath(path, PathStyle.Windows))),
    ["literalPatterns"] = Strings(paths.Select(RestoreCommand.LiteralPattern)),
    ["redacted"] = Strings(lines.Select(Redact)),
    ["opaque"] = Strings(paths.Select(redactor.OpaquePlaceholder)),
    ["withoutCredentials"] = Strings(lines.Select(PathRedactor.StripCredentials)),
    ["passwords"] = new JsonArray([.. Read("passwords.json").AsArray().Select(row => row!.AsArray())
        .Select(row => (Key: row[0]!.GetValue<string>(), Id: row[1]!.GetValue<string>()))
        .Select(row => RepositoryKeys.IsValidMasterKey(row.Key) ? (JsonNode?)RepositoryKeys.Password(row.Key, row.Id) : null)]),
    ["commands"] = new JsonArray([.. commands.Select(command => (JsonNode?)Strings(command))]),
};

File.WriteAllText(
    Path.Combine(fixtures, "dot-net.json"),
    output.ToJsonString(new JsonSerializerOptions { WriteIndented = false, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }) + "\n");
