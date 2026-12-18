using System.Text;

using FutoBackups.Core.Licences;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Dialogs;

public static class AboutDialog
{
    public const string MetainfoPath = "/org/futo/Backups/org.futo.Backups.metainfo.xml";

    public static Adw.AboutDialog Create(AppServices services)
    {
        var about = Gio.Functions.ResourcesGetInfo(MetainfoPath, Gio.ResourceLookupFlags.None, out _, out _)
            ? Adw.AboutDialog.NewFromAppdata(MetainfoPath, null)
            : Adw.AboutDialog.New();
        about.SetApplicationIcon(LinuxIcons.App);
        about.SetApplicationName(Text.CommonAppName);
        A11y.DialogName(about, Text.CommonAboutApp);
        about.SetDeveloperName("FUTO");
        about.SetVersion(services.Model.AppVersion);
        about.SetWebsite("https://futo.cloud/");
        about.SetSupportUrl(Links.Support.AbsoluteUri);
        about.SetIssueUrl(Links.Issues.AbsoluteUri);
        var components = LicenceList.Load(AppContext.BaseDirectory);
        if (components.FirstOrDefault(component => component.Name == Text.CommonAppName) is { } app)
        {
            about.SetLicenseType(Gtk.License.Custom);
            about.SetLicense(Markup.Plain(app.LicenceText));
        }

        var helperNotices = Path.Combine(AppContext.BaseDirectory, "futo-backups-helper.THIRD-PARTY-NOTICES.txt");
        foreach (var component in components.Where(component => component.Name != Text.CommonAppName).Concat(LicenceList.LoadNotices(helperNotices)))
        {
            var link = Markup.Plain(component.Url);
            about.AddLegalSection($"{component.Name} {component.Version}", null, Gtk.License.Custom, $"<a href=\"{link}\">{link}</a>\n\n{Markup.Plain(component.LicenceText)}");
        }

        foreach (var library in new[] { "GTK", "libadwaita", "GLib" })
        {
            about.AddLegalSection(library, null, Gtk.License.Lgpl21, null);
        }

        about.SetDebugInfo(DebugInfo(services));
        return about;
    }

    public static string DebugInfo(AppServices services)
    {
        var os = OsRelease.Read();
        return new StringBuilder()
            .Append(Text.CommonAppName).Append(' ').Append(services.Model.AppVersion).Append('\n')
            .Append("OS: ").Append(os.PrettyName).Append('\n')
            .Append("Desktop: ").Append(Environment.GetEnvironmentVariable("XDG_CURRENT_DESKTOP") ?? "unknown").Append('\n')
            .Append("Session: ").Append(Environment.GetEnvironmentVariable("XDG_SESSION_TYPE") ?? "unknown").Append('\n')
            .Append(Versions.Runtime).Append('\n')
            .Append("Snapshot helper: ").Append(services.HelperVersion ?? "not installed").Append('\n')
            .Append("Secrets: ").Append(services.SecretStorage == SecretStorage.Keyring ? "keyring" : "file").Append('\n')
            .Append("Tray: ").Append(services.Tray?.IsRegistered == true ? "registered" : "not registered").Append('\n')
            .ToString();
    }
}
