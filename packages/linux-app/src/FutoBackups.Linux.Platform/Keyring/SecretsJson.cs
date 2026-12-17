using System.Text.Json.Serialization;

namespace FutoBackups.Linux.Platform.Keyring;

[JsonSerializable(typeof(Dictionary<string, string>))]
internal sealed partial class SecretsJson : JsonSerializerContext;
