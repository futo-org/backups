using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Restic;

internal sealed class FeaturedRestic(IResticExecuting inner, IReadOnlyList<string> features) : IResticExecuting
{
    public const string Variable = "RESTIC_FEATURES";

    public Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default) =>
        inner.RunAsync(WithFeatures(invocation, features), onLine, cancellation);

    internal static ResticInvocation WithFeatures(ResticInvocation invocation, IReadOnlyList<string> features)
    {
        var environment = new Dictionary<string, string>(invocation.Environment);
        var enabled = environment.TryGetValue(Variable, out var current)
            ? current.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
            : [];
        enabled.AddRange(features.Where(feature => !enabled.Contains(feature, StringComparer.Ordinal)));
        environment[Variable] = string.Join(',', enabled);
        return invocation with { Environment = environment };
    }
}
