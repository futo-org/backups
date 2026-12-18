namespace FutoBackups.Linux.Platform.Helper;

public sealed class SnapshotHelperUnavailableException(string? errorName, string message, Exception? innerException = null) : Exception(message, innerException)
{
    public string? ErrorName { get; } = errorName;
}

public sealed class SnapshotHelperRefusedException(string errorName, string message) : Exception(message)
{
    public string ErrorName { get; } = errorName;
}

public sealed class SnapshotHelperLostException(string message, Exception? innerException = null) : Exception(message, innerException);
