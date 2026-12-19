namespace FutoBackups.Linux.Platform.Helper;

public sealed record FolderProbe(string Path, string Filesystem, string Method, bool Snapshot, string Reason, string Detail, IReadOnlyList<NestedProbe> Nested)
{
    internal static FolderProbe Unopened(string path, string detail) => new(path, string.Empty, "none", false, "error", detail, []);
}

public sealed record NestedProbe(string Path, string Filesystem, string Method, bool Snapshot, string Source, string Reason, string Detail);
