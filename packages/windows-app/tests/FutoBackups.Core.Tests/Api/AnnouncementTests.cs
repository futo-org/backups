using System.Globalization;

using FutoBackups.Core.Api;

namespace FutoBackups.Core.Tests.Api;

public class AnnouncementTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-16T12:00:00Z", CultureInfo.InvariantCulture);

    private static Announcement Notice(string id, bool dismissable = true, DateTimeOffset? expiresAt = null) =>
        new(id, $"Title {id}", "Body", AnnouncementSeverity.Info, dismissable, null, expiresAt ?? Now.AddDays(1));

    [Theory]
    [InlineData("info", AnnouncementSeverity.Info)]
    [InlineData("success", AnnouncementSeverity.Success)]
    [InlineData("warning", AnnouncementSeverity.Warning)]
    [InlineData("danger", AnnouncementSeverity.Danger)]
    [InlineData("critical", AnnouncementSeverity.Info)]
    public void SeveritiesReadFromTheServer(string value, AnnouncementSeverity expected) =>
        Assert.Equal(expected, Announcement.SeverityFrom(value));

    [Theory]
    [InlineData("Read more", "https://futo.cloud/status", true)]
    [InlineData("Read more", "http://localhost:5173/billing", true)]
    [InlineData("Read more", "file:///C:/Windows/System32/calc.exe", false)]
    [InlineData("Read more", "ms-settings:privacy", false)]
    [InlineData("Read more", "not a url", false)]
    [InlineData("", "https://futo.cloud/status", false)]
    [InlineData(null, null, false)]
    public void OnlyWebLinksAreKept(string? label, string? url, bool kept) =>
        Assert.Equal(kept, Announcement.LinkFrom(label, url) is not null);

    [Fact]
    public void DismissedAnnouncementsAreHidden()
    {
        var visible = Announcement.Visible([Notice("a"), Notice("b")], ["a"], Now);

        Assert.Equal(["b"], visible.Select(announcement => announcement.Id));
    }

    [Fact]
    public void AnAnnouncementThatCannotBeDismissedStaysEvenIfItWasDismissedBefore()
    {
        var visible = Announcement.Visible([Notice("a", dismissable: false)], ["a"], Now);

        Assert.Equal(["a"], visible.Select(announcement => announcement.Id));
    }

    [Fact]
    public void ExpiredAnnouncementsAreHiddenBeforeTheNextRefresh()
    {
        var visible = Announcement.Visible([Notice("a", expiresAt: Now), Notice("b", expiresAt: Now.AddMinutes(1))], [], Now);

        Assert.Equal(["b"], visible.Select(announcement => announcement.Id));
    }

    [Fact]
    public void DismissalsOfAnnouncementsNoLongerReturnedAreForgotten()
    {
        var kept = Announcement.DismissalsStillReturned(["gone", "b"], [Notice("a"), Notice("b")]);

        Assert.Equal(["b"], kept);
    }
}
