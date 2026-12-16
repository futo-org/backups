using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Platform;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.ViewModels;

public sealed record AnnouncementItem(Announcement Announcement)
{
    public string Title => Announcement.Title;

    public string Message => Announcement.Body;

    public InfoBarSeverity Severity => Announcement.Severity switch
    {
        AnnouncementSeverity.Danger => InfoBarSeverity.Error,
        AnnouncementSeverity.Warning => InfoBarSeverity.Warning,
        AnnouncementSeverity.Success => InfoBarSeverity.Success,
        _ => InfoBarSeverity.Informational,
    };

    public bool IsClosable => Announcement.Dismissable;

    public bool HasLink => Announcement.Link is not null;

    public string LinkLabel => Announcement.Link?.Label ?? string.Empty;
}

public sealed partial class AnnouncementsViewModel(AppModel model) : ModelViewModel(model)
{
    public IReadOnlyList<AnnouncementItem> Items => Model.Announcements.Select(announcement => new AnnouncementItem(announcement)).ToList();

    public bool HasItems => Model.Announcements.Count > 0;

    [RelayCommand]
    private void Dismiss(AnnouncementItem item) => Model.DismissAnnouncement(item.Announcement.Id);

    [RelayCommand]
    private static void OpenLink(AnnouncementItem item)
    {
        if (item.Announcement.Link is { } link)
        {
            FileExplorer.OpenUrl(link.Url);
        }
    }
}
