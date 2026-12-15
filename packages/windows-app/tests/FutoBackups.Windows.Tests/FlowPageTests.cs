using System.Xml.Linq;

namespace FutoBackups.Windows.Tests;

public sealed class FlowPageTests
{
    [Fact]
    public void FolderSelectionShowsTheCurrentError()
    {
        var page = XElement.Load(Path.Combine(AppContext.BaseDirectory, "Pages", "FlowPage.xaml"));
        var error = Assert.Single(page.Descendants(page.Name.Namespace + "TextBlock"),
            element => (string?)element.Attribute("Text") == "{x:Bind Flow.FolderError, Mode=OneWay}");

        Assert.Equal("{x:Bind Flow.HasFolderError, Mode=OneWay}", (string?)error.Attribute("Visibility"));
        Assert.Equal("Assertive", (string?)error.Attribute("AutomationProperties.LiveSetting"));
    }
}
