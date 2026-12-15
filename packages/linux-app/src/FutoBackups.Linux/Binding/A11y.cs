using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace FutoBackups.Linux.Binding;

public static partial class A11y
{
    private const string GtkLibrary = "libgtk-4.so.1";
    private const string GObjectLibrary = "libgobject-2.0.so.0";
    private const nuint StringType = 16 << 2;
    private const nuint BooleanType = 5 << 2;
    private const nuint DoubleType = 15 << 2;
    private const nuint IntType = 6 << 2;

    private static readonly TimeSpan RepeatWindow = TimeSpan.FromSeconds(1);
    private static readonly Dictionary<string, DateTimeOffset> Announced = [];
    private static readonly ConditionalWeakTable<Gtk.Widget, StrongBox<bool>> Hiding = [];

    public static void Label(Gtk.Widget widget, string text) => SetString(widget, Gtk.AccessibleProperty.Label, text);

    public static void Rename(Gtk.Widget widget, string text)
    {
        widget.ResetRelation(Gtk.AccessibleRelation.LabelledBy);
        Label(widget, text);
    }

    public static void Description(Gtk.Widget widget, string text) => SetString(widget, Gtk.AccessibleProperty.Description, text);

    public static void NotLabelledByOthers(Gtk.Widget widget) => ResetRelation(Handle(widget), Gtk.AccessibleRelation.LabelledBy);

    public static void DialogName(Adw.Dialog dialog, string name)
    {
        Label(dialog, name);
        dialog.OnMap += (sender, _) => LabelSheets(sender, name);
        // libadwaita puts a new floating or bottom sheet in place and then swaps these classes, also while the dialog is open.
        dialog.OnNotify += (sender, args) =>
        {
            if (args.Pspec.GetName() == "css-classes" && sender is Gtk.Widget shown)
            {
                LabelSheets(shown, name);
            }
        };
    }

    private static void LabelSheets(Gtk.Widget dialog, string name)
    {
        foreach (var sheet in Descendants(dialog).Where(widget => widget.GetAccessibleRole() == Gtk.AccessibleRole.Dialog))
        {
            Label(sheet, name);
        }
    }

    public static void Hidden(Gtk.Widget widget, bool hidden = true)
    {
        if (Hiding.TryGetValue(widget, out var wanted))
        {
            wanted.Value = hidden;
        }
        else
        {
            var box = new StrongBox<bool>(hidden);
            Hiding.Add(widget, box);
            widget.OnMap += (_, _) => GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
            {
                if (box.Value && widget.GetMapped())
                {
                    SetHidden(widget, true);
                }

                return false;
            }));
        }

        SetHidden(widget, hidden);
    }

    private static void SetHidden(Gtk.Widget widget, bool hidden)
    {
        var value = Boolean(hidden);
        try
        {
            UpdateStates(Handle(widget), 1, [Gtk.AccessibleState.Hidden], [value]);
        }
        finally
        {
            ValueUnset(ref value);
        }
    }

    public static void Invalid(Gtk.Widget widget, bool invalid)
    {
        var value = default(GValue);
        ValueInit(ref value, IntType);
        ValueSetInt(ref value, invalid ? (int)Gtk.AccessibleInvalidState.True : (int)Gtk.AccessibleInvalidState.False);
        try
        {
            UpdateStates(Handle(widget), 1, [Gtk.AccessibleState.Invalid], [value]);
        }
        finally
        {
            ValueUnset(ref value);
        }
    }

    public static void Range(Gtk.Widget widget, double min, double max, double now, string text)
    {
        GValue[] values = [Double(min), Double(max), Double(now), String(text)];
        try
        {
            UpdateProperties(Handle(widget), values.Length, [Gtk.AccessibleProperty.ValueMin, Gtk.AccessibleProperty.ValueMax, Gtk.AccessibleProperty.ValueNow, Gtk.AccessibleProperty.ValueText], values);
        }
        finally
        {
            for (var index = 0; index < values.Length; index++)
            {
                ValueUnset(ref values[index]);
            }
        }
    }

    public static void Announce(Gtk.Widget widget, string text, Gtk.AccessibleAnnouncementPriority priority)
    {
        if (string.IsNullOrWhiteSpace(text) || !widget.GetMapped() || widget.GetRoot() is not Gtk.Window { Visible: true } window) return;
        var now = DateTimeOffset.Now;
        foreach (var (announced, at) in Announced)
        {
            if (now - at >= RepeatWindow)
            {
                Announced.Remove(announced);
            }
        }

        if (!Announced.TryAdd(text, now)) return;
        window.Announce(text, priority);
    }

    public static GObject.ConstructArgument Role(Gtk.AccessibleRole role) => new("accessible-role", new GObject.Value(role));

    private static void SetString(Gtk.Widget widget, Gtk.AccessibleProperty property, string text)
    {
        var value = String(text);
        try
        {
            UpdateProperties(Handle(widget), 1, [property], [value]);
        }
        finally
        {
            ValueUnset(ref value);
        }
    }

    private static nint Handle(Gtk.Widget widget) => widget.Handle.DangerousGetHandle();

    private static IEnumerable<Gtk.Widget> Descendants(Gtk.Widget root)
    {
        for (var child = root.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            yield return child;
            foreach (var inner in Descendants(child))
            {
                yield return inner;
            }
        }
    }

    private static GValue String(string text)
    {
        var value = default(GValue);
        ValueInit(ref value, StringType);
        ValueSetString(ref value, text);
        return value;
    }

    private static GValue Boolean(bool flag)
    {
        var value = default(GValue);
        ValueInit(ref value, BooleanType);
        ValueSetBoolean(ref value, flag ? 1 : 0);
        return value;
    }

    private static GValue Double(double number)
    {
        var value = default(GValue);
        ValueInit(ref value, DoubleType);
        ValueSetDouble(ref value, number);
        return value;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GValue
    {
        public nuint Type;
        public ulong First;
        public ulong Second;
    }

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_accessible_update_property_value")]
    private static partial void UpdateProperties(nint self, int count, [In] Gtk.AccessibleProperty[] properties, [In] GValue[] values);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_accessible_update_state_value")]
    private static partial void UpdateStates(nint self, int count, [In] Gtk.AccessibleState[] states, [In] GValue[] values);

    [LibraryImport(GtkLibrary, EntryPoint = "gtk_accessible_reset_relation")]
    private static partial void ResetRelation(nint self, Gtk.AccessibleRelation relation);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_init")]
    private static partial nint ValueInit(ref GValue value, nuint type);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_string", StringMarshalling = StringMarshalling.Utf8)]
    private static partial void ValueSetString(ref GValue value, string text);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_boolean")]
    private static partial void ValueSetBoolean(ref GValue value, int flag);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_double")]
    private static partial void ValueSetDouble(ref GValue value, double number);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_int")]
    private static partial void ValueSetInt(ref GValue value, int number);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_unset")]
    private static partial void ValueUnset(ref GValue value);
}
