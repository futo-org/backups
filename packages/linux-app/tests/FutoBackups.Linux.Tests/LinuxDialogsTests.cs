using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class LinuxDialogsTests
{
    [Fact]
    public async Task AnUpdateResultStacksOverAnOpenConfirmationAndARepeatedAlertIsDropped()
    {
        var shown = new List<(string Heading, TaskCompletionSource<string> Answer)>();
        var dialogs = new LinuxDialogs(new WindowHost(), (heading, _, _, _, _) =>
        {
            var answer = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            shown.Add((heading, answer));
            return answer.Task;
        });

        var confirm = dialogs.AlertAsync(Text.SettingsWriteOnceConfirmTitle, Text.SettingsWriteOnceConfirmBody, [], Alerts.Cancel, Alerts.Cancel);
        var result = dialogs.AlertAsync(Text.UpdatesUpToDateTitle, Text.UpdatesUpToDateBody, [], Alerts.Close, Alerts.Close);
        var repeated = await dialogs.AlertAsync(Text.SettingsWriteOnceConfirmTitle, Text.SettingsWriteOnceConfirmBody, [], Alerts.Cancel, Alerts.Cancel);

        Assert.Equal([Text.SettingsWriteOnceConfirmTitle, Text.UpdatesUpToDateTitle], shown.Select(alert => alert.Heading));
        Assert.Equal(Alerts.Cancel, repeated);
        shown[1].Answer.SetResult(Alerts.Close);
        Assert.Equal(Alerts.Close, await result);
        Assert.True(dialogs.IsAlertOpen);
        Assert.True(dialogs.IsBusy);
        shown[0].Answer.SetResult(Alerts.Confirm);
        Assert.Equal(Alerts.Confirm, await confirm);
        Assert.False(dialogs.IsAlertOpen);
        Assert.False(dialogs.IsBusy);
    }
}
