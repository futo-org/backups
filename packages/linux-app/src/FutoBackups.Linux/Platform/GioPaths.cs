namespace FutoBackups.Linux.Platform;

internal static class GioPaths
{
    public static string? Of(Gio.File? file) => Of(file, Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"));

    public static string? Of(Gio.File? file, string? runtimeDirectory) =>
        file?.GetPath() is { Length: > 0 } path && !NativePath.InPortal(path, runtimeDirectory) ? path : null;
}
