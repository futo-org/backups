using System.Text.Json.Serialization;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Support;

namespace FutoBackups.Core;

[JsonSourceGenerationOptions(WriteIndented = true, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(AppConfig))]
[JsonSerializable(typeof(RetentionPolicy))]
internal sealed partial class ConfigJsonContext : JsonSerializerContext;

[JsonSerializable(typeof(AutomaticSpeedTest))]
[JsonSerializable(typeof(PendingKeyRotation))]
[JsonSerializable(typeof(ProxyControl))]
[JsonSerializable(typeof(SupportLogLine))]
internal sealed partial class CompactJsonContext : JsonSerializerContext;
