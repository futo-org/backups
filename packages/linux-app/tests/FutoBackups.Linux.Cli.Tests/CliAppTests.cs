using System.Net;
using System.Text.Json;

using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class CliAppTests
{
    [Theory]
    [InlineData("status")]
    [InlineData("doctor")]
    [InlineData("login")]
    [InlineData("logout")]
    [InlineData("setup")]
    public async Task NonRootCommandsPointToSudoAndTheDesktopApp(string verb)
    {
        var run = await RunAsync(verb);

        Assert.Equal(2, run.Code);
        Assert.Empty(run.Output);
        Assert.Equal("Use sudo to run futo-backups-cli as root, or use the FUTO Backups desktop app for a personal account.\n", run.Error);
    }

    [Theory]
    [InlineData("version")]
    [InlineData("--version")]
    public async Task NonRootCanReadTheVersion(string verb)
    {
        var run = await RunAsync(verb);

        Assert.Equal(0, run.Code);
        Assert.Equal("1.2.3\n", run.Output);
        Assert.Empty(run.Error);
    }

    [Fact]
    public async Task NonRootCanReadHelp()
    {
        var run = await RunAsync("status", "-h");

        Assert.Equal(0, run.Code);
        Assert.StartsWith("Usage: futo-backups-cli", run.Output, StringComparison.Ordinal);
        Assert.Empty(run.Error);
    }

    [Theory]
    [InlineData("missing", "Unknown command: missing.\n")]
    [InlineData("--missing", "Unknown option: --missing.\n")]
    public async Task UnknownSyntaxExitsWithUsage(string argument, string message)
    {
        var run = await RunAsync(argument);

        Assert.Equal(2, run.Code);
        Assert.Empty(run.Output);
        Assert.Equal(message, run.Error);
    }

    [Fact]
    public async Task JsonSuccessWritesExactlyOneResultDocument()
    {
        var run = await RunAsync("version", "--json");

        Assert.Equal(0, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var result = Assert.Single(json.RootElement.EnumerateObject());
        Assert.Equal("result", result.Name);
        Assert.Equal("1.2.3", result.Value.GetProperty("version").GetString());
    }

    [Theory]
    [InlineData("status", "root-required")]
    [InlineData("--missing", "usage")]
    public async Task JsonFailureWritesExactlyOneErrorDocument(string argument, string code)
    {
        var run = await RunAsync(argument, "--json");

        Assert.Equal(2, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var error = Assert.Single(json.RootElement.EnumerateObject());
        Assert.Equal("error", error.Name);
        Assert.Equal(code, error.Value.GetProperty("code").GetString());
        Assert.NotEmpty(error.Value.GetProperty("message").GetString()!);
    }

    [Fact]
    public async Task InvalidJsonSwitchStillReturnsAJsonUsageError()
    {
        var run = await RunAsync("status", "--json=true");

        Assert.Equal(2, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var error = json.RootElement.GetProperty("error");
        Assert.Equal("usage", error.GetProperty("code").GetString());
        Assert.Equal("The --json option doesn't take a value.", error.GetProperty("message").GetString());
    }

    [Fact]
    public async Task UnexpectedCommandFailuresReturnOneErrorDocument()
    {
        var run = await RunAsAsync(0, "status", "--json");

        Assert.Equal(1, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var error = Assert.Single(json.RootElement.EnumerateObject());
        Assert.Equal("error", error.Name);
        Assert.Equal("failed", error.Value.GetProperty("code").GetString());
        Assert.Equal("The command failed unexpectedly.", error.Value.GetProperty("message").GetString());
    }

    [Fact]
    public async Task UnexpectedCommandFailuresGoToStandardError()
    {
        var run = await RunAsAsync(0, "status");

        Assert.Equal(1, run.Code);
        Assert.Empty(run.Output);
        Assert.Equal("The command failed unexpectedly.\n", run.Error);
    }

    private static Task<(int Code, string Output, string Error)> RunAsync(params string[] args) => RunAsAsync(1000, args);

    private static async Task<(int Code, string Output, string Error)> RunAsAsync(uint userId, params string[] args)
    {
        using var terminal = new TerminalCapture();
        using var http = new HttpClient(new FakeDiscoveryHandler(HttpStatusCode.OK));
        var profile = new Profile(string.Empty, string.Empty, string.Empty);
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => Task.FromResult<ProcessResult?>(null),
            () => throw new InvalidOperationException(), new Discovery(http));
        var host = new AccountHost(profile, "device", false, new Random(1), TimeProvider.System, (_, _, _) => throw new InvalidOperationException());
        var app = new CliApp(terminal, () => userId, "1.2.3", diagnostics, host);

        var code = await app.RunAsync(args);
        return (code, terminal.Output.ToString()!, terminal.Error.ToString()!);
    }
}
