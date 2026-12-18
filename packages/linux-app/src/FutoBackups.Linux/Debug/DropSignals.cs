using System.Runtime.InteropServices;

namespace FutoBackups.Linux.Debug;

public static unsafe partial class DropSignals
{
    private const string GObjectLibrary = "libgobject-2.0.so.0";
    private const string GtkLibrary = "libgtk-4.so.1";
    private const nuint BooleanType = 5 << 2;
    private const nuint DoubleType = 15 << 2;

    public static bool Drop(Gtk.DropTarget target, IReadOnlyList<string> paths)
    {
        var files = paths.Select(Gio.FileHelper.NewForPath).ToArray();
        var fileList = Gdk.FileList.NewFromArray(files, (nuint)files.Length);
        var inner = default(GValue);
        var values = new GValue[4];
        var result = default(GValue);
        ValueInit(&inner, Gdk.FileList.GetGType());
        ValueSetBoxed(&inner, fileList.Handle.DangerousGetHandle());
        GC.KeepAlive(fileList);
        fixed (GValue* parameters = values)
        {
            Instance(parameters, target);
            ValueInit(&parameters[1], ValueType());
            ValueSetBoxed(&parameters[1], (nint)(&inner));
            Number(&parameters[2], 0);
            Number(&parameters[3], 0);
            ValueInit(&result, BooleanType);
            try
            {
                Emit(parameters, SignalLookup("drop", Gtk.DropTarget.GetGType()), 0, &result);
                return ValueGetBoolean(&result) != 0;
            }
            finally
            {
                ValueUnset(&result);
                for (var index = 0; index < values.Length; index++)
                {
                    ValueUnset(&parameters[index]);
                }

                ValueUnset(&inner);
            }
        }
    }

    public static void Enter(Gtk.DropTarget target)
    {
        var values = new GValue[3];
        var result = default(GValue);
        fixed (GValue* parameters = values)
        {
            Instance(parameters, target);
            Number(&parameters[1], 0);
            Number(&parameters[2], 0);
            ValueInit(&result, DragActionType());
            Emit(parameters, SignalLookup("enter", Gtk.DropTarget.GetGType()), 0, &result);
            ValueUnset(&result);
            for (var index = 0; index < values.Length; index++)
            {
                ValueUnset(&parameters[index]);
            }
        }
    }

    public static void Leave(Gtk.DropTarget target)
    {
        var instance = default(GValue);
        Instance(&instance, target);
        Emit(&instance, SignalLookup("leave", Gtk.DropTarget.GetGType()), 0, null);
        ValueUnset(&instance);
    }

    private static void Instance(GValue* value, Gtk.DropTarget target)
    {
        ValueInit(value, Gtk.DropTarget.GetGType());
        ValueSetObject(value, target.Handle.DangerousGetHandle());
        GC.KeepAlive(target);
    }

    private static void Number(GValue* value, double number)
    {
        ValueInit(value, DoubleType);
        ValueSetDouble(value, number);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GValue
    {
        public nuint Type;
        public ulong First;
        public ulong Second;
    }

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_init")]
    private static partial GValue* ValueInit(GValue* value, nuint type);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_object")]
    private static partial void ValueSetObject(GValue* value, nint instance);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_boxed")]
    private static partial void ValueSetBoxed(GValue* value, nint boxed);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_set_double")]
    private static partial void ValueSetDouble(GValue* value, double number);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_get_boolean")]
    private static partial int ValueGetBoolean(GValue* value);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_unset")]
    private static partial void ValueUnset(GValue* value);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_value_get_type")]
    private static partial nuint ValueType();

    [LibraryImport(GObjectLibrary, EntryPoint = "g_signal_lookup", StringMarshalling = StringMarshalling.Utf8)]
    private static partial uint SignalLookup(string name, nuint type);

    [LibraryImport(GObjectLibrary, EntryPoint = "g_signal_emitv")]
    private static partial void Emit(GValue* instanceAndParameters, uint signal, uint detail, GValue* result);

    [LibraryImport(GtkLibrary, EntryPoint = "gdk_drag_action_get_type")]
    private static partial nuint DragActionType();
}
