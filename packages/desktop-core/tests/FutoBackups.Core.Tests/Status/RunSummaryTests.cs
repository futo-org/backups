using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.Tests.Status;

public class RunSummaryTests
{
    [Fact]
    public void ACompleteRunListsItemsAmountProcessedNewFilesAndDataAdded() =>
        Assert.Equal(
            $"{182_340.ToString("N0", CultureInfo.CurrentCulture)} items · {48.2.ToString("0.#", Format.Culture)} GB · 37 new files · 120 MB added",
            RunSummary.Detail(new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 182_340, BytesProcessed = 48_213_000_000, FilesNew = 37, DataAdded = 120_000_000 }));

    [Fact]
    public void OneItemAndOneNewFileAreSingular() =>
        Assert.Equal("1 item · 1 new file", RunSummary.Detail(new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 1, FilesNew = 1 }));

    [Fact]
    public void ARunWithoutCountsHasNoDetail() =>
        Assert.Equal(string.Empty, RunSummary.Detail(new RunRecord { Status = BackupStatus.Failed, Message = "connect failed" }));

    [Fact]
    public void ARunThatResumedAnInterruptedBackupEndsWithTheFilesItResumed() =>
        Assert.Equal(
            $"37 new files · 120 MB added · {41_200.ToString("N0", CultureInfo.CurrentCulture)} files ({11.8.ToString("0.#", Format.Culture)} GB) resumed from the interrupted backup",
            RunSummary.Detail(new RunRecord { Status = BackupStatus.Complete, FilesNew = 37, DataAdded = 120_000_000, FilesResumed = 41_200, BytesResumed = 11_800_000_000 }));

    [Fact]
    public void OneResumedFileIsSingular() =>
        Assert.Equal("1 file (5 MB) resumed from the interrupted backup", RunSummary.Resumed(1, 5_000_000));

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    public void ARunThatResumedNoFilesDoesNotMentionResuming(int? files)
    {
        Assert.Null(RunSummary.Resumed(files, 0));
        Assert.Equal("1 new file", RunSummary.Detail(new RunRecord { Status = BackupStatus.Complete, FilesNew = 1, FilesResumed = files }));
    }
}
