using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class CommandLineTests
{
    [Theory]
    [InlineData("version", Verbs.Version, false, false, false, false)]
    [InlineData("--version", Verbs.Version, false, false, false, false)]
    [InlineData("--json status --check --yes", Verbs.Status, true, true, true, true)]
    [InlineData("doctor --non-interactive", Verbs.Doctor, false, true, false, false)]
    [InlineData("-- status", Verbs.Status, false, false, false, false)]
    public void ParsesGlobalAndCommandOptions(string input, string verb, bool json, bool nonInteractive, bool check, bool yes)
    {
        var command = CommandLine.Parse(input.Split(' '));

        Assert.Null(command.Error);
        Assert.Equal(verb, command.Verb);
        Assert.Equal(json, command.Json);
        Assert.Equal(nonInteractive, command.NonInteractive);
        Assert.Equal(check, command.Has(Verbs.Check));
        Assert.Equal(yes, command.Has(Verbs.Yes));
    }

    [Fact]
    public void KeepsRepeatedValuesInOrderAcrossAliasesAndAssignments()
    {
        var command = CommandLine.Parse(["-b", "first backup", "status", "--backup=second", "--backup", "third", "--wait=1.5", "--wait", "0"]);

        Assert.Null(command.Error);
        Assert.Equal(["first backup", "second", "third"], command.Flags[Verbs.Backup]);
        Assert.Equal(["1.5", "0"], command.Flags[Verbs.Wait]);
    }

    [Theory]
    [InlineData("-h")]
    [InlineData("--help doctor")]
    [InlineData("doctor -h --json")]
    [InlineData("status --backup -h")]
    [InlineData("unsupported --unknown -h")]
    public void HelpWorksAnywhereBeforeTheOptionTerminator(string input)
    {
        var command = CommandLine.Parse(input.Split(' '));

        Assert.True(command.Has(Verbs.Help));
        Assert.Null(command.Error);
    }

    [Theory]
    [InlineData("status -- -h", "Unexpected argument: -h.")]
    [InlineData("status -- --check", "Unexpected argument: --check.")]
    [InlineData("status --check=yes", "The --check option doesn't take a value.")]
    [InlineData("doctor --check", "Unknown option: --check.")]
    [InlineData("status --backup=", "The --backup option needs a value.")]
    [InlineData("status --wait=NaN", "Give --wait a non-negative number of seconds.")]
    [InlineData("status --wait=-Infinity", "Give --wait a non-negative number of seconds.")]
    [InlineData("status --wait=Infinity", "Give --wait a non-negative number of seconds.")]
    [InlineData("status --wait=-1", "Give --wait a non-negative number of seconds.")]
    [InlineData("status --wait=", "The --wait option needs a value.")]
    [InlineData("status --wait --yes", "The --wait option needs a value.")]
    [InlineData("status detail", "Unexpected argument: detail.")]
    public void ReportsTheInvalidArgument(string input, string message)
    {
        var command = CommandLine.Parse(input.Split(' '));

        Assert.False(command.Has(Verbs.Help));
        Assert.Equal(message, command.Error);
    }
}
