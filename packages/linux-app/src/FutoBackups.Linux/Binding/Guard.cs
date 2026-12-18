using System.Globalization;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Binding;

public static class Guard
{
    private const UnixFileMode OwnerOnlyDirectory = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;

    private static AppModel? model;
    private static SynchronizationContext? context;

    public static string CrashLog { get; set; } = Path.Combine(XdgDirectories.Current().AppState, "crash.log");

    public static void Attach(AppModel attached, SynchronizationContext main)
    {
        model = attached;
        context = main;
    }

    public static void Detach()
    {
        model = null;
        context = null;
    }

    public static void OnUnhandled(Exception error, string source)
    {
        try
        {
            LogCrash(error);
            if (model is not { } current) return;
            current.LastError = string.Format(CultureInfo.CurrentCulture, Text.ErrorRanIntoProblem, error.Message);
            current.ReportUnhandledError(error, source);
        }
        catch (Exception)
        {
        }
    }

    public static void Report(Exception error, string source)
    {
        if (context is { } main && Environment.CurrentManagedThreadId != Bindings.MainThreadId)
        {
            main.Post(_ => OnUnhandled(error, source), null);
            return;
        }

        OnUnhandled(error, source);
    }

    public static void LogCrash(object? error)
    {
        try
        {
            Log.Record($"Unhandled error ({error?.GetType().Name ?? "unknown"})");
            Directory.CreateDirectory(Path.GetDirectoryName(CrashLog)!, OwnerOnlyDirectory);
            File.AppendAllText(CrashLog, $"{DateTimeOffset.Now:O} {error}\n\n");
        }
        catch (Exception)
        {
        }
    }

    public static GLib.SourceFunc Source(Func<bool> body, bool keepAfterError = false) => () =>
    {
        try
        {
            return body();
        }
        catch (Exception error)
        {
            OnUnhandled(error, "ui");
            return keepAfterError;
        }
    };

    public static Task Task(Task task)
    {
        task.ContinueWith(
            static faulted =>
            {
                var error = faulted.Exception!.GetBaseException();
                if (context is { } main)
                {
                    main.Post(_ => OnUnhandled(error, "task"), null);
                }
                else
                {
                    LogCrash(error);
                }
            },
            CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
        return task;
    }
}
