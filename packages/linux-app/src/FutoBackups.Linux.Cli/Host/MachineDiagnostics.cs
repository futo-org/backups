using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class MachineDiagnostics(Profile profile, LaunchProcess launch, Func<SnapshotHelper> snapshotHelper, Discovery discovery)
{
    public async Task<StatusResult> StatusAsync()
    {
        var setUp = File.Exists(profile.MachineFile);
        var service = ServiceAsync();
        var helper = HelperAsync();
        return new StatusResult(setUp, await service, await helper);
    }

    public async Task<DoctorResult> DoctorAsync()
    {
        var setUp = File.Exists(profile.MachineFile);
        var checks = await Task.WhenAll(CheckHelperAsync(), CheckServiceAsync(setUp), CheckServerAsync(), CheckClockAsync());
        return new DoctorResult([.. checks, CheckSecrets(setUp)]);
    }

    private async Task<HelperStatus> HelperAsync()
    {
        var helper = snapshotHelper();
        var available = await helper.GetAvailabilityAsync();
        if (available is null) return new HelperStatus(HelperState.Unknown);
        if (!available.Value) return new HelperStatus(HelperState.Missing);

        var version = await helper.VersionAsync();
        if (string.IsNullOrWhiteSpace(version)) return new HelperStatus(HelperState.Unknown);

        try
        {
            var protocol = await helper.ProtocolAsync();
            var state = protocol is >= HelperDiskSnapshots.MinimumProtocol ? HelperState.Ready : HelperState.TooOld;
            return new HelperStatus(state, version, protocol);
        }
        catch (Exception error) when (error is SnapshotHelperUnavailableException or SnapshotHelperRefusedException)
        {
            return new HelperStatus(HelperState.Unknown, version);
        }
    }

    private async Task<ServiceState> ServiceAsync()
    {
        var result = await launch(CliConstants.Systemctl, CliConstants.ServiceArguments);
        return result switch
        {
            { ExitCode: CliConstants.ProcessSucceeded } => ServiceState.Active,
            { ExitCode: CliConstants.UnitNotActive or CliConstants.UnitNotFound } => ServiceState.Inactive,
            _ => ServiceState.Unknown,
        };
    }

    private async Task<CheckResult> CheckHelperAsync()
    {
        var helper = await HelperAsync();
        return new CheckResult(Verbs.Helper, helper.Status == HelperState.Ready ? Verbs.Ok : Verbs.Failed, DiagnosticText.Helper(helper));
    }

    private async Task<CheckResult> CheckServiceAsync(bool setUp)
    {
        if (!setUp)
        {
            var message = string.Format(CultureInfo.CurrentCulture, Text.CliDoctorServiceBeforeSetup, CliConstants.ServiceUnit);
            return new CheckResult(Verbs.Service, Verbs.Skipped, message);
        }

        var service = await ServiceAsync();
        return new CheckResult(Verbs.Service, service switch
        {
            ServiceState.Active => Verbs.Ok,
            ServiceState.Inactive => Verbs.Failed,
            _ => Verbs.Skipped,
        }, DiagnosticText.Service(service));
    }

    private async Task<CheckResult> CheckServerAsync()
    {
        var server = AppConfig.ProductionServerUrl;
        using var timeout = new CancellationTokenSource(CliConstants.DiagnosticTimeout);
        try
        {
            await discovery.ResolveAsync(server, timeout.Token);
            return new CheckResult(Verbs.Server, Verbs.Ok, string.Format(CultureInfo.CurrentCulture, Text.CliDoctorServerOk, server.Host));
        }
        catch (Exception error) when (error is HttpRequestException or IOException or OperationCanceledException or DiscoveryException or UnexpectedResponseException or YuccaApiException or InvalidOperationException)
        {
            return new CheckResult(Verbs.Server, Verbs.Failed, string.Format(CultureInfo.CurrentCulture, Text.CliDoctorServerFailed, server.Host));
        }
    }

    private async Task<CheckResult> CheckClockAsync()
    {
        var result = await launch(CliConstants.Timedatectl, CliConstants.ClockArguments);
        return (result?.ExitCode, result?.Output.Trim()) switch
        {
            (CliConstants.ProcessSucceeded, CliConstants.Synchronized) => new CheckResult(Verbs.Clock, Verbs.Ok, Text.CliDoctorClockOk),
            (CliConstants.ProcessSucceeded, CliConstants.Unsynchronized) => new CheckResult(Verbs.Clock, Verbs.Warning, Text.CliDoctorClockWarning),
            _ => new CheckResult(Verbs.Clock, Verbs.Skipped, Text.CliDoctorClockSkipped),
        };
    }

    private CheckResult CheckSecrets(bool setUp)
    {
        if (!setUp) return new CheckResult(Verbs.Secrets, Verbs.Skipped, Text.CliDoctorSecretsBeforeSetup);

        try
        {
            var directory = IsPrivate(profile.PrivateDirectory, isDirectory: true);
            if (directory is null) return new CheckResult(Verbs.Secrets, Verbs.Skipped, Text.CliDoctorSecretsAbsent);
            if (!directory.Value || IsPrivate(profile.SecretsFile, isDirectory: false) == false)
            {
                return new CheckResult(Verbs.Secrets, Verbs.Failed, Text.CliDoctorSecretsFailed);
            }

            return new CheckResult(Verbs.Secrets, Verbs.Ok, Text.CliDoctorSecretsOk);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new CheckResult(Verbs.Secrets, Verbs.Failed, Text.CliDoctorSecretsUnreadable);
        }
    }

    private static bool? IsPrivate(string path, bool isDirectory)
    {
        try
        {
            var attributes = File.GetAttributes(path);
            if (attributes.HasFlag(FileAttributes.ReparsePoint) || attributes.HasFlag(FileAttributes.Directory) != isDirectory) return false;
            var expected = isDirectory ? CliConstants.PrivateDirectoryMode : CliConstants.PrivateFileMode;
            return File.GetUnixFileMode(path) == expected;
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
    }
}
