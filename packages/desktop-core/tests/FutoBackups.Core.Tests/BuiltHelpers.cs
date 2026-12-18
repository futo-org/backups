using System.Runtime.InteropServices;

using FutoBackups.Core.Restic;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests;

public static class BuiltHelpers
{
    public static string? Built(Helper helper)
    {
        var arch = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64";
        var executable = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "build", "helpers", arch, helper.FileName(DesktopPlatform.Current)));
        return File.Exists(executable) ? executable : null;
    }

    public static string Locate(Helper helper)
    {
        var executable = Built(helper);
        Assert.SkipWhen(executable is null, $"Build the test project to build {helper.FileName(DesktopPlatform.Current)} first.");
        return executable!;
    }

    public static ResticRunner Restic() => new(Locate(Helper.Restic), DesktopPlatform.Current.ResticVariables);

    public static Func<CancellationToken, Task<IResticProxyChannel>> ProxyChannel() =>
        OperatingSystem.IsWindows() ? NamedPipeChannel.OpenAsync
        : OperatingSystem.IsLinux() ? SocketPairChannel.OpenAsync
        : throw new PlatformNotSupportedException();
}
