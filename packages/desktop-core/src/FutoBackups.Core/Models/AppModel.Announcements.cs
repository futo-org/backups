using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Api;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    public static readonly TimeSpan AnnouncementsRefreshInterval = TimeSpan.FromMinutes(15);

    private IReadOnlyList<Announcement> fetchedAnnouncements = [];
    private int announcementsGeneration;
    private DateTimeOffset? announcementsRequestedAt;

    [ObservableProperty] public partial IReadOnlyList<Announcement> Announcements { get; private set; } = [];

    public async Task RefreshAnnouncementsAsync()
    {
        var generation = ++announcementsGeneration;
        announcementsRequestedAt = DateTimeOffset.Now;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, sessionToken);
            var fetched = await client.ListAnnouncementsAsync();
            if (generation != announcementsGeneration) return;
            fetchedAnnouncements = fetched;
            var kept = Announcement.DismissalsStillReturned(Config.DismissedAnnouncementIds, fetched);
            if (kept.Count != Config.DismissedAnnouncementIds.Count)
            {
                UpdateConfig(config => config with { DismissedAnnouncements = kept.Count == 0 ? null : kept });
            }

            ShowAnnouncements();
        }
        catch (Exception)
        {
        }
    }

    public void DismissAnnouncement(string id)
    {
        if (Config.DismissedAnnouncementIds.Contains(id) || !fetchedAnnouncements.Any(announcement => announcement.Id == id && announcement.Dismissable)) return;
        UpdateConfig(config => config with { DismissedAnnouncements = [.. config.DismissedAnnouncementIds, id] });
        ShowAnnouncements();
    }

    private void ResetAnnouncements()
    {
        fetchedAnnouncements = [];
        ShowAnnouncements();
        _ = RefreshAnnouncementsAsync();
    }

    private void RefreshAnnouncementsWhenDue()
    {
        ShowAnnouncements();
        if (announcementsRequestedAt is { } requested && DateTimeOffset.Now - requested < AnnouncementsRefreshInterval) return;
        _ = RefreshAnnouncementsAsync();
    }

    private void ShowAnnouncements()
    {
        var visible = Announcement.Visible(fetchedAnnouncements, Config.DismissedAnnouncementIds, DateTimeOffset.Now);
        if (!visible.SequenceEqual(Announcements))
        {
            Announcements = visible;
        }
    }
}
