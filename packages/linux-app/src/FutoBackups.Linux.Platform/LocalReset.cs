using System.ComponentModel;

using FutoBackups.Core.Models;

namespace FutoBackups.Linux.Platform;

public static class LocalReset
{
    public static bool IsRunning(AppModel model) => model.IsResetting || model.BackupDeletion is BackupDeletionState.RemovingThisPc;

    public static Task SettledAsync(AppModel model) => SettledAsync(model, () => IsRunning(model));

    public static async Task SettledAsync(INotifyPropertyChanged source, Func<bool> running)
    {
        var settled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Changed(object? sender, PropertyChangedEventArgs args)
        {
            if (!running())
            {
                settled.TrySetResult();
            }
        }

        source.PropertyChanged += Changed;
        try
        {
            Changed(source, new PropertyChangedEventArgs(null));
            await settled.Task;
        }
        finally
        {
            source.PropertyChanged -= Changed;
        }
    }
}
