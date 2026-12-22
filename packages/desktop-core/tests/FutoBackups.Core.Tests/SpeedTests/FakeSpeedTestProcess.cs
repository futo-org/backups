using FutoBackups.Core.Api;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;

namespace FutoBackups.Core.Tests.SpeedTests;

internal sealed class FakeSpeedTestProcess
{
    public const string Started = """echo '{"type":"started","version":1}'""";

    private readonly string folder = Directory.CreateTempSubdirectory("futo-speed-").FullName;

    public FakeSpeedTestProcess(params string[] steps)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "The fake restic-proxy is a shell script.");
        File.WriteAllText(PathOf("steps"), string.Join('\n', steps) + "\n");
        File.CreateSymbolicLink(Executable, Path.Combine(AppContext.BaseDirectory, "SpeedTests", "fake-restic-proxy.sh"));
    }

    public string Executable => PathOf("restic-proxy");

    public ResticProxyCommand Command => new(Executable, ["PATH"], new ClientHeaders("test-app", "1.2.3"));

    public SpeedTestRunner Runner(SpeedTestTimeouts? timeouts = null, TimeProvider? clock = null, Action<string>? onLog = null) => new(Command, timeouts, clock, onLog);

    public string PathOf(string name) => Path.Combine(folder, name);

    public string Written(string name) => File.ReadAllText(PathOf(name));
}

internal static class SpeedTestSamples
{
    public const string ConnectionId = "6f1f0c8e-5d0b-4d0a-9c1e-2b7a4e9d3c55";

    public const string Upload = """{"rttMs":23.4,"jitterMs":1.4,"loadedRttMs":85.2,"maxBitsPerSecond":10000000000,"stages":[{"connections":4,"openedConnections":4,"bitsPerSecond":94000000,"capped":false,"samples":[94000000]},{"connections":16,"openedConnections":16,"bitsPerSecond":412000000,"capped":false,"samples":[412000000]}]}""";

    public const string Download = """{"rttMs":23.4,"jitterMs":1.4,"loadedRttMs":40.1,"maxBitsPerSecond":1000000000,"stages":[{"connections":4,"openedConnections":4,"bitsPerSecond":7400000,"capped":false,"samples":[7400000]},{"connections":16,"openedConnections":16,"bitsPerSecond":971000000,"capped":true,"samples":[971000000]}]}""";

    public static string Json(string trigger = "manual", string? connectionId = ConnectionId, string createdAt = "2026-12-20T09:30:00Z", string download = Download, int connections = 16) =>
        $$"""{"id":"0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f","createdAt":"{{createdAt}}","trigger":"{{trigger}}","siteCode":"test","connectionId":{{(connectionId is null ? "null" : $"\"{connectionId}\"")}},"connections":{{connections}},"hostApp":null,"hostVersion":null,"sdkVersion":null,"os":null,"upload":{{Upload}},"download":{{download}}}""";

    public static SpeedTestResult Result(string trigger = "manual", string? connectionId = ConnectionId, string createdAt = "2026-12-20T09:30:00Z", string download = Download, int connections = 16) =>
        SpeedTestLine.Parse($$"""{"type":"result","result":{{Json(trigger, connectionId, createdAt, download, connections)}}}""") is SpeedTestEvent.Finished finished ? finished.Result : throw new InvalidOperationException("The sample is not a result.");
}
