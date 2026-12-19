using FutoBackups.Core.Models;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Tests;

public sealed class CompletionGateTests
{
    [Fact]
    public void ACompletionWaitsForTheWindowAndADismissalClearsIt()
    {
        var gate = new CompletionGate();
        var failed = new Completion(Text.StatusLastBackupFailed, Text.StatusCheckConnection, StatusTint.Critical);
        var done = new Completion(Text.RunBackupComplete, Text.StatusNoChanges, StatusTint.Success);

        Assert.Equal(CompletionStep.Hold, gate.Changed(true, failed, windowVisible: false));
        Assert.Equal(CompletionStep.Show, gate.WindowShown(true, failed));
        Assert.Equal(CompletionStep.None, gate.WindowShown(true, failed));
        Assert.Equal(CompletionStep.None, gate.Changed(true, failed, windowVisible: true));
        Assert.Equal(CompletionStep.Show, gate.Changed(true, done, windowVisible: true));
        Assert.Equal(CompletionStep.Dismiss, gate.Changed(false, done, windowVisible: true));
        Assert.Equal(CompletionStep.None, gate.Changed(false, done, windowVisible: true));

        Assert.Equal(CompletionStep.Show, gate.Changed(true, done, windowVisible: true));
        gate.Dismissed();
        Assert.Equal(CompletionStep.None, gate.Changed(false, done, windowVisible: true));
        Assert.Equal(CompletionStep.Hold, gate.Changed(true, done, windowVisible: false));
        Assert.Equal(CompletionStep.None, gate.Changed(false, done, windowVisible: false));
        Assert.Equal(CompletionStep.None, gate.WindowShown(false, done));
    }
}
