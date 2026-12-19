using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

using CommunityToolkit.Mvvm.Input;

using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed partial class KeyEntryTests
{
    private const string Key = "0123 4567 89AB CDEF";
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(10);

    [Fact]
    public void ASelectedKeyIsNotOfferedOnThePrimaryClipboard()
    {
        RequireDisplay();
        using var entry = NewKeyEntry();
        var window = Gtk.Window.New();
        try
        {
            Show(window, entry);
            entry.TextView.GetBuffer().SetText(Key, -1);

            SelectAll(entry.TextView);

            Assert.NotEqual(Key, PrimaryText(entry.TextView));
        }
        finally
        {
            window.Destroy();
        }
    }

    [Fact]
    public void ASelectedKeyStaysOffThePrimaryClipboardWhenTheEntryIsRealizedAgain()
    {
        RequireDisplay();
        using var entry = NewKeyEntry();
        using var criticals = new GtkCriticals();
        var window = Gtk.Window.New();
        try
        {
            Show(window, entry);
            entry.TextView.GetBuffer().SetText(Key, -1);
            window.SetChild(null);
            Show(window, entry);

            SelectAll(entry.TextView);

            Assert.NotEqual(Key, PrimaryText(entry.TextView));
            Assert.Empty(criticals.Messages);
        }
        finally
        {
            window.Destroy();
        }
    }

    private static void RequireDisplay()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") is not null || Environment.GetEnvironmentVariable("DISPLAY") is not null, "needs a GTK display");
        Gtk.Module.Initialize();
        Assert.SkipUnless(Gtk.Functions.InitCheck(), "could not open the GTK display");
    }

    private static KeyEntry NewKeyEntry()
    {
        var draft = string.Empty;
        return new KeyEntry(() => draft, value => draft = value, () => string.Empty, () => false, new RelayCommand(() => { }), new Unchanging(), ["Draft", "Hint", "Invalid"]);
    }

    private static void Show(Gtk.Window window, KeyEntry entry)
    {
        window.SetChild(entry.Root);
        window.Present();
        Pump(entry.TextView.GetRealized);
    }

    private static void SelectAll(Gtk.TextView view)
    {
        var buffer = view.GetBuffer();
        buffer.GetBounds(out var start, out var end);
        buffer.SelectRange(start, end);
    }

    // Only this process can put the key on the private display's primary clipboard, and GDK then holds it as local content.
    private static string? PrimaryText(Gtk.Widget widget)
    {
        var primary = widget.GetPrimaryClipboard();
        if (primary.GetContent() is null) return null;

        var read = primary.ReadTextAsync();
        Pump(() => read.IsCompleted);
        return read.Result;
    }

    private static void Pump(Func<bool> done)
    {
        var main = GLib.MainContext.Default();
        var waited = Stopwatch.StartNew();
        while (!done())
        {
            Assert.True(waited.Elapsed < Deadline, "the main loop did not settle");
            main.Iteration(false);
        }
    }

    // GirCore's GLib.Functions.LogSetHandler cannot marshal the domain into its managed callback, so this registers one directly.
    private sealed partial class GtkCriticals : IDisposable
    {
        private const string Domain = "Gtk";
        private readonly List<string> messages = [];
        private readonly GCHandle target;
        private readonly uint handler;

        public unsafe GtkCriticals()
        {
            target = GCHandle.Alloc(messages);
            handler = SetHandler(Domain, GLib.LogLevelFlags.LevelCritical, &Logged, GCHandle.ToIntPtr(target));
        }

        public IReadOnlyList<string> Messages => messages;

        public void Dispose()
        {
            RemoveHandler(Domain, handler);
            target.Free();
        }

        [UnmanagedCallersOnly]
        private static void Logged(nint domain, GLib.LogLevelFlags level, nint message, nint messages) =>
            ((List<string>)GCHandle.FromIntPtr(messages).Target!).Add(Marshal.PtrToStringUTF8(message) ?? string.Empty);

        [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_log_set_handler", StringMarshalling = StringMarshalling.Utf8)]
        private static unsafe partial uint SetHandler(string domain, GLib.LogLevelFlags levels, delegate* unmanaged<nint, GLib.LogLevelFlags, nint, nint, void> handler, nint data);

        [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_log_remove_handler", StringMarshalling = StringMarshalling.Utf8)]
        private static partial void RemoveHandler(string domain, uint handler);
    }

    private sealed class Unchanging : INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler? PropertyChanged
        {
            add { }
            remove { }
        }
    }
}
