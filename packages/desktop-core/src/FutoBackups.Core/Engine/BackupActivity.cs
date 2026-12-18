using FutoBackups.Core.State;

namespace FutoBackups.Core.Engine;

public static class BackupActivity
{
    public static EngineActivity Combined(IReadOnlyDictionary<BackupDestination, EngineActivity> activities)
    {
        var uploading = activities.Values.OfType<EngineActivity.BackingUp>().ToList();
        if (uploading.Count > 0)
        {
            var slowest = uploading.MinBy(activity => activity.Progress.PercentDone)!;
            var speed = activities.GetValueOrDefault(BackupDestination.Futo) is EngineActivity.BackingUp futo ? futo.Speed : slowest.Speed;
            return slowest with { Speed = speed };
        }

        return activities.Values.FirstOrDefault(activity => activity is EngineActivity.Preparing)
            ?? activities.Values.FirstOrDefault(activity => activity is EngineActivity.Pruning)
            ?? activities.Values.FirstOrDefault()
            ?? new EngineActivity.Preparing();
    }
}
