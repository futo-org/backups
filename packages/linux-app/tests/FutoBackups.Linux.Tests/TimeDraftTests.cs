using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Tests;

public sealed class TimeDraftTests
{
    private static readonly TimeSpan Stored = new(22, 0, 0);

    [Fact]
    public void ReopeningATimeStillBeingSavedShowsItAndClosingUnchangedSavesNothingMore()
    {
        var store = new SlowStore(Stored);
        store.Pick(23);

        store.Draft.Open(twelve: false);

        Assert.Equal(23, store.Draft.Hour);
        Assert.False(store.Draft.Close());
        Assert.Equal([new TimeSpan(23, 0, 0)], store.Writes);
        Assert.Equal(new TimeSpan(23, 0, 0), store.Draft.Shown);
    }

    [Fact]
    public void ATimeThatLandsLeavesNothingToSaveAgain()
    {
        var store = new SlowStore(Stored);
        store.Pick(23);

        store.Land(0);
        store.Draft.Open(twelve: false);

        Assert.False(store.Draft.Close());
        Assert.Equal([new TimeSpan(23, 0, 0)], store.Writes);
    }

    [Fact]
    public void ClosingAPickerOpenedOnATimeThatWasThenDroppedSavesTheTimeItShows()
    {
        var store = new SlowStore(Stored);
        store.Pick(7);
        store.Draft.Open(twelve: false);
        store.Fail(0);
        store.AnotherSaveLands();

        Assert.True(store.Draft.Close());
        Assert.Equal([new TimeSpan(7, 0, 0), new TimeSpan(7, 0, 0)], store.Writes);
    }

    [Fact]
    public void ATimeWhoseSaveFailsAfterThePickerClosedStaysShown()
    {
        var store = new SlowStore(Stored);
        store.Pick(23);
        Assert.Equal(new TimeSpan(23, 0, 0), store.Draft.Shown);

        store.Fail(0);

        Assert.Equal(Stored, store.Stored);
        Assert.Equal(new TimeSpan(23, 0, 0), store.Draft.Shown);
    }

    [Fact]
    public void AnEarlierSaveLandingKeepsALaterTimeStillBeingSaved()
    {
        var store = new SlowStore(Stored);
        store.Pick(21);
        store.Pick(7);

        store.Land(0);
        Assert.Equal(new TimeSpan(7, 0, 0), store.Draft.Shown);
        store.Fail(1);

        Assert.Equal(new TimeSpan(21, 0, 0), store.Stored);
        Assert.Equal(new TimeSpan(7, 0, 0), store.Draft.Shown);
    }

    [Fact]
    public void AFailedTimeIsDroppedOnceAnotherSaveClearsTheError()
    {
        var store = new SlowStore(Stored);
        store.Pick(23);
        store.Fail(0);

        store.AnotherSaveLands();

        Assert.Equal(Stored, store.Draft.Shown);
    }

    // Saves finish only when a test says so, and like the view model each announces its result before its task completes
    private sealed class SlowStore
    {
        private readonly List<(TimeSpan Value, TaskCompletionSource Done)> saves = [];

        public SlowStore(TimeSpan stored)
        {
            Stored = stored;
            Draft = new TimeDraft(() => Stored, value => saves.Add((value, new TaskCompletionSource())), () => Failed, () => saves[^1].Done.Task);
        }

        public TimeSpan Stored { get; private set; }

        public bool Failed { get; private set; }

        public TimeDraft Draft { get; }

        public IEnumerable<TimeSpan> Writes => saves.Select(save => save.Value);

        public void Pick(int hour)
        {
            Draft.Open(twelve: false);
            Draft.SetHour(hour);
            Draft.Close();
        }

        public void Land(int index)
        {
            Stored = saves[index].Value;
            Draft.StoredChanged();
            AnotherSaveLands();
            saves[index].Done.SetResult();
        }

        public void Fail(int index)
        {
            Failed = true;
            Draft.FailureChanged();
            saves[index].Done.SetResult();
        }

        public void AnotherSaveLands()
        {
            if (!Failed) return;

            Failed = false;
            Draft.FailureChanged();
        }
    }
}
