using System.Text.Json;
using System.Text.Json.Serialization;

using FutoBackups.Core.State;

namespace FutoBackups.Core.SpeedTests;

internal sealed record AutomaticSpeedTest(
    [property: JsonPropertyName("notBefore")] DateTimeOffset NotBefore,
    [property: JsonPropertyName("doneAt")] DateTimeOffset? DoneAt = null);

public sealed class AutomaticSpeedTests(string file, Func<IDisposable?> claimMachine, TimeProvider? clock = null, Random? random = null)
{
    public const string FileName = "speed-test.json";

    internal static readonly TimeSpan ExistingInstallSpread = TimeSpan.FromHours(24);
    internal static readonly TimeSpan NewInstallAge = TimeSpan.FromHours(1);
    internal static readonly TimeSpan RetryDelay = TimeSpan.FromHours(3);

    private readonly TimeProvider clock = clock ?? TimeProvider.System;
    private readonly Random random = random ?? Random.Shared;
    private AutomaticSpeedTest? saved;

    public static AutomaticSpeedTests Standard(DesktopPlatform platform) =>
        new(Path.Combine(platform.ConfigDirectory, FileName), MachineClaim.TryTake);

    public static bool Allows(AppConfig config, MachineState machine) =>
        !machine.OnMeteredConnection && config.Throttle.BytesPerSec <= 0 && config.BackupConditions.Required.All(condition => condition.IsMet(machine));

    public bool IsDue(DateTimeOffset telemetryConsentedAt)
    {
        var now = clock.GetUtcNow();
        saved ??= Read() ?? Plan(telemetryConsentedAt, now);
        return IsDue(saved, now);
    }

    public IDisposable? TryBegin()
    {
        var claim = claimMachine();
        if (claim is null) return null;
        var now = clock.GetUtcNow();
        saved = Read() ?? saved;
        if (IsDue(saved, now) && Save(new AutomaticSpeedTest(now + RetryDelay)) is not null) return claim;
        claim.Dispose();
        return null;
    }

    public void Finish()
    {
        var now = clock.GetUtcNow();
        saved = new AutomaticSpeedTest(now, now);
        Save(saved);
    }

    public void Forget() => saved = null;

    private static bool IsDue(AutomaticSpeedTest? saved, DateTimeOffset now) =>
        saved is { DoneAt: null } && (now >= saved.NotBefore || saved.NotBefore - now > ExistingInstallSpread);

    private AutomaticSpeedTest? Plan(DateTimeOffset telemetryConsentedAt, DateTimeOffset now)
    {
        using var claim = claimMachine();
        return claim is null ? null : Read() ?? Save(First(telemetryConsentedAt, now));
    }

    private AutomaticSpeedTest First(DateTimeOffset telemetryConsentedAt, DateTimeOffset now) =>
        new(now - telemetryConsentedAt < NewInstallAge ? now : now + (ExistingInstallSpread * random.NextDouble()));

    private AutomaticSpeedTest? Read()
    {
        try
        {
            return File.Exists(file) ? JsonSerializer.Deserialize(File.ReadAllText(file), CompactJsonContext.Default.AutomaticSpeedTest) : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    private AutomaticSpeedTest? Save(AutomaticSpeedTest updated)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            var temporary = file + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(updated, CompactJsonContext.Default.AutomaticSpeedTest));
            File.Move(temporary, file, true);
            return saved = updated;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}
