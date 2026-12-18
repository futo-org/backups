using System.Text.RegularExpressions;
using System.Xml.Linq;

using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed partial class CliTextTests
{
    [GeneratedRegex("\"", RegexOptions.CultureInvariant)]
    private static partial Regex StringLiteral();

    [Fact]
    public void AllCliResourcesCarryTheLinuxComment()
    {
        var resource = XDocument.Load(Path.Combine(AppContext.BaseDirectory, "Text.resx"));
        var strings = resource.Root!.Elements("data")
            .Where(entry => ((string?)entry.Attribute("name"))?.StartsWith("Cli", StringComparison.Ordinal) == true).ToList();

        Assert.NotEmpty(strings);
        Assert.All(strings, entry => Assert.Equal("Linux", (string?)entry.Element("comment")));
    }

    [Theory]
    [InlineData("Commands")]
    [InlineData("Output")]
    public void CommandsAndHumanRendererUseResourcesAndSyntaxConstants(string folder)
    {
        var files = Directory.GetFiles(Path.Combine(AppContext.BaseDirectory, "TextSources", folder), "*.cs", SearchOption.AllDirectories);

        Assert.NotEmpty(files);
        Assert.All(files, file => Assert.DoesNotMatch(StringLiteral(), File.ReadAllText(file)));
    }

    [Fact]
    public void HelpListsEveryImplementedVerb()
    {
        var displayed = HumanRenderer.HelpLines().Select(line => line.TrimStart().Split(' ')[0]);

        Assert.All(Verbs.Commands, verb => Assert.Contains(verb, displayed));
        Assert.DoesNotContain(Verbs.Setup, displayed);
        Assert.DoesNotContain(Verbs.Check, displayed);
        Assert.Contains(HumanRenderer.HelpLines(), line => line.TrimStart().StartsWith("status --check ", StringComparison.Ordinal));
    }
}
