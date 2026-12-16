using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Debug;

public sealed class MockOwnerHelper
{
    public const string Version = "0.1.0";
    public const string Confirms = "confirms";
    public const string Declines = "declines";
    public const string NoAgent = "no-agent";
    public const string Missing = "missing";
    public const string Outdated = "outdated";
    public const string TimesOut = "times-out";

    public string Answer { get; set; } = Confirms;

    public string? HelperVersion => Answer == Missing ? null : Version;

    public List<string> Reasons { get; } = [];

    public Task<bool> ConfirmAsync(string reason)
    {
        Reasons.Add(reason);
        return Answer switch
        {
            Declines or "declined" => Task.FromResult(false),
            NoAgent or "unavailable" => Task.FromException<bool>(new SnapshotHelperUnavailableException(SnapshotHelper.NoAgentError, "no polkit authentication agent is running for the caller's session")),
            Missing => Task.FromException<bool>(new SnapshotHelperUnavailableException("org.freedesktop.DBus.Error.ServiceUnknown", "The name org.futo.Backups.Helper1 was not provided by any .service files")),
            Outdated => Task.FromException<bool>(new SnapshotHelperUnavailableException("org.freedesktop.DBus.Error.UnknownMethod", "No such method ConfirmOwner")),
            TimesOut => Task.FromException<bool>(new SnapshotHelperUnavailableException(null, "The snapshot helper did not answer in time")),
            _ => Task.FromResult(true),
        };
    }
}
