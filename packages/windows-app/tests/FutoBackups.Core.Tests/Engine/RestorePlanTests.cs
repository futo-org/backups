using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public class RestorePlanTests
{
    [Fact]
    public void ARenamedCollisionDropsAWholeCharacterWhenShorteningTheName()
    {
        var name = new string('a', 253) + "\U0001F600";
        var target = @"C:\Users\test\Restored";
        var entry = new SnapshotEntry(name, $"/C/Users/test/{name}", ResticNodeKind.Directory);

        var claimed = RestorePlan.ClaimName(entry, target, new HashSet<string>(), path => path != Path.Combine(target, name));

        Assert.Equal(Path.Combine(target, new string('a', 253) + " 2"), claimed);
    }

    [Fact]
    public void ARenamedCollisionWithAnExtensionTooLongToKeepNumbersTheShortenedWholeName()
    {
        var name = "a." + new string('b', 253);
        var target = @"C:\Users\test\Restored";
        var entry = new SnapshotEntry(name, $"/C/Users/test/{name}", ResticNodeKind.File);

        var claimed = RestorePlan.ClaimName(entry, target, new HashSet<string>(), path => path != Path.Combine(target, name));

        Assert.Equal(Path.Combine(target, "a." + new string('b', 251) + " 2"), claimed);
    }
}
