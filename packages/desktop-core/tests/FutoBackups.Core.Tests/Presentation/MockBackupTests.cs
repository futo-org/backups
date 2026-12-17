using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Core.Tests.Presentation;

public sealed class MockBackupTests
{
    [Fact]
    public void AWarningOnAMockBackupKeepsItsSuccessfulCleanUp()
    {
        var cleanUp = new CleanUpOutcome(BackupStatus.Complete, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch.AddSeconds(1));
        var record = new RunRecord { Status = BackupStatus.Complete, CleanUp = cleanUp };
        var warnings = new BackupWarnings([], 1);

        var warned = MockEngine.WithWarnings(record, warnings, null);

        Assert.Equal(BackupStatus.Warn, warned.Status);
        Assert.Equal(warnings, warned.Warnings);
        Assert.Equal(cleanUp, warned.CleanUp);
    }
}
