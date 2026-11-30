using System.Runtime.InteropServices;

namespace FutoBackups.Platform;

public static class TaskbarIdentity
{
    private const string AppId = "FUTO.Backups";
    private const ushort StringType = 31;
    private static readonly Guid AppUserModelKeys = new("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    private static readonly Guid PropertyStoreId = new("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");

    public static void Apply(nint window, string displayName)
    {
        var executable = Environment.ProcessPath;
        var storeId = PropertyStoreId;
        if (executable is null || SHGetPropertyStoreForWindow(window, ref storeId, out var store) != 0) return;
        try
        {
            Set(store, 5, AppId);
            Set(store, 2, $"\"{executable}\"");
            Set(store, 4, displayName);
            Set(store, 3, $"{executable},0");
            store.Commit();
        }
        finally
        {
            Marshal.ReleaseComObject(store);
        }
    }

    private static void Set(IPropertyStore store, uint id, string value)
    {
        var key = new PropertyKey { FormatId = AppUserModelKeys, PropertyId = id };
        var variant = new PropVariant { Type = StringType, Value = Marshal.StringToCoTaskMemUni(value) };
        try
        {
            store.SetValue(ref key, ref variant);
        }
        finally
        {
            Marshal.FreeCoTaskMem(variant.Value);
        }
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(nint window, ref Guid interfaceId, out IPropertyStore store);

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid FormatId;
        public uint PropertyId;
    }

    [StructLayout(LayoutKind.Explicit, Size = 16)]
    private struct PropVariant
    {
        [FieldOffset(0)]
        public ushort Type;

        [FieldOffset(8)]
        public nint Value;
    }

    [ComImport]
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);

        void GetAt(uint index, out PropertyKey key);

        void GetValue(ref PropertyKey key, out PropVariant value);

        void SetValue(ref PropertyKey key, ref PropVariant value);

        void Commit();
    }
}
