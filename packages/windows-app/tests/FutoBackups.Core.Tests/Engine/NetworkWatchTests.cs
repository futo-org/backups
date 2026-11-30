using FutoBackups.Core.Engine;

namespace FutoBackups.Core.Tests.Engine;

public class NetworkWatchTests
{
    [Fact]
    public void ANetworkChangeArrivingAfterDisposalIsIgnored()
    {
        var watch = new NetworkWatch(() => { });
        watch.Dispose();

        var error = Record.Exception(() => watch.OnAddressChanged(null, EventArgs.Empty));

        Assert.Null(error);
    }
}
