using System.Globalization;

using FutoBackups.Core.Tests.Models;
using FutoBackups.Core.Util;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Presentation;

[Collection(nameof(SystemTimeZone))]
public sealed class HistoryTimeZoneTests : IDisposable
{
    private readonly string? originalZone = Environment.GetEnvironmentVariable("TZ");

    public void Dispose() => UseZone(originalZone);

    private static void UseZone(string? zone)
    {
        Environment.SetEnvironmentVariable("TZ", zone);
        TimeZoneInfo.ClearCachedData();
    }

    [Fact]
    public async Task ASnapshotThatStaysInItsDayShowsItsTimeInTheZoneTheSystemChangesTo()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux takes the local time zone from TZ, so only there can a test change it.");
        UseZone("Europe/London");
        var world = new AppWorld();
        world.Engine.SnapshotList =
        [
            new Snapshot("s2", "s2", DateTimeOffset.Parse("2026-12-11T02:00:00Z", CultureInfo.InvariantCulture), ["/home/sam/Documents"], "laptop", [], null, null, null),
            new Snapshot("s1", "s1", DateTimeOffset.Parse("2026-12-10T18:00:00Z", CultureInfo.InvariantCulture), ["/home/sam/Documents"], "laptop", [], null, null, null),
        ];
        var model = await world.SignedInAsync();
        using var history = new HistoryViewModel(model, new FakePickers(), new FakeDialogs(), new FakeFiles());
        model.Tick();
        Assert.Collection(history.SnapshotDays,
            day => Assert.Equal("s2", Assert.Single(day.Snapshots).Snapshot.Id),
            day => Assert.Equal("s1", Assert.Single(day.Snapshots).Snapshot.Id));
        var inLondon = Assert.Single(history.SnapshotDays[1].Snapshots);
        var changed = new List<string?>();
        history.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        Environment.SetEnvironmentVariable("TZ", "America/New_York");
        model.Tick();

        Assert.Contains(nameof(HistoryViewModel.SnapshotDays), changed);
        var inNewYork = Assert.Single(history.SnapshotDays);
        Assert.Equal(["s2", "s1"], inNewYork.Snapshots.Select(item => item.Snapshot.Id));
        var item = inNewYork.Snapshots[1];
        Assert.Equal(Format.Time(DateTimeOffset.Parse("2026-12-10T13:00:00-05:00", CultureInfo.InvariantCulture)), item.TimeText);
        Assert.NotEqual(inLondon.TimeText, item.TimeText);
    }
}
