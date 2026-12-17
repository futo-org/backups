namespace FutoBackups.ResticWrapper;

public static class ResticTreePath
{
    public const string Root = "/";

    public static string? Parent(string treePath)
    {
        if (treePath == Root) return null;
        var slash = treePath.LastIndexOf('/');
        if (slash < 0) return null;
        return slash == 0 ? Root : treePath[..slash];
    }
}
