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
}
