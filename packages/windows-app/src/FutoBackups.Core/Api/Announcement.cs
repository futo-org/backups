namespace FutoBackups.Core.Api;

public enum AnnouncementSeverity
{
    Info,
    Success,
    Warning,
    Danger,
}

public sealed record AnnouncementLink(string Label, Uri Url);

public sealed record Announcement(string Id, string Title, string Body, AnnouncementSeverity Severity, bool Dismissable, AnnouncementLink? Link, DateTimeOffset ExpiresAt)
{
    public static AnnouncementSeverity SeverityFrom(string value) => value switch
    {
        "success" => AnnouncementSeverity.Success,
        "warning" => AnnouncementSeverity.Warning,
        "danger" => AnnouncementSeverity.Danger,
        _ => AnnouncementSeverity.Info,
    };

    public static AnnouncementLink? LinkFrom(string? label, string? url) =>
        !string.IsNullOrWhiteSpace(label) && Uri.TryCreate(url, UriKind.Absolute, out var parsed) && (parsed.Scheme == Uri.UriSchemeHttps || parsed.Scheme == Uri.UriSchemeHttp)
            ? new AnnouncementLink(label, parsed)
            : null;

    public static IReadOnlyList<Announcement> Visible(IReadOnlyList<Announcement> announcements, IReadOnlyList<string> dismissed, DateTimeOffset now) =>
        announcements.Where(announcement => announcement.ExpiresAt > now && !(announcement.Dismissable && dismissed.Contains(announcement.Id))).ToList();

    public static IReadOnlyList<string> DismissalsStillReturned(IReadOnlyList<string> dismissed, IReadOnlyList<Announcement> returned) =>
        dismissed.Where(id => returned.Any(announcement => announcement.Id == id)).ToList();
}
