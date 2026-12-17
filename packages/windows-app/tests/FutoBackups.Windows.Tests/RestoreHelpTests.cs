using System.Xml.Linq;

namespace FutoBackups.Windows.Tests;

public sealed class RestoreHelpTests
{
    [Fact]
    public void HistoryShowsTheReasonEvenWhenRestoreAllIsDisabled()
    {
        var page = Load("HistoryPage");
        var restore = Assert.Single(page.Descendants(page.Name.Namespace + "Button"),
            element => (string?)element.Attribute("Content") == "{x:Bind s:Text.HistoryRestoreAll}");

        Assert.Equal("{x:Bind CanRestore}", (string?)restore.Attribute("IsEnabled"));
        Assert.Equal("{x:Bind RestoreDescription}", (string?)restore.Attribute("AutomationProperties.HelpText"));
        Assert.Equal("{x:Bind RestoreHelp}", (string?)restore.Parent?.Attribute("ToolTipService.ToolTip"));
    }

    [Fact]
    public void TheSnapshotBrowserExplainsWhyItsPrimaryActionIsUnavailable()
    {
        var dialog = Load("SnapshotBrowser");
        const string help = "{x:Bind ViewModel.RestoreHelp, Mode=OneWay}";

        Assert.Equal("{x:Bind ViewModel.CanRestore, Mode=OneWay}", (string?)dialog.Attribute("IsPrimaryButtonEnabled"));
        Assert.Equal(help, (string?)dialog.Attribute("AutomationProperties.HelpText"));
        Assert.Contains(dialog.Descendants(dialog.Name.Namespace + "TextBlock"), element => (string?)element.Attribute("Text") == help);
    }

    private static XElement Load(string page) => XElement.Load(Path.Combine(AppContext.BaseDirectory, "Pages", page + ".xaml"));
}
