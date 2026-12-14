using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Api;
using FutoBackups.Core.Models;

namespace FutoBackups.Presentation.ViewModels;

public sealed record AnnouncementItem(Announcement Announcement)
{
    public string Title => Announcement.Title;

    public string Message => Announcement.Body;

    public AnnouncementSeverity Severity => Announcement.Severity;

    public bool IsClosable => Announcement.Dismissable;

    public bool HasLink => Announcement.Link is not null;

    public string LinkLabel => Announcement.Link?.Label ?? string.Empty;
}

public sealed partial class AnnouncementsViewModel(AppModel model, IBrowser browser) : ModelViewModel(model)
{
    public IReadOnlyList<AnnouncementItem> Items => Model.Announcements.Select(announcement => new AnnouncementItem(announcement)).ToList();

    public bool HasItems => Model.Announcements.Count > 0;

    [RelayCommand]
    private void Dismiss(AnnouncementItem item) => Model.DismissAnnouncement(item.Announcement.Id);

    [RelayCommand]
    private void OpenLink(AnnouncementItem item)
    {
        if (item.Announcement.Link is { } link)
        {
            browser.Open(link.Url);
        }
    }
}
