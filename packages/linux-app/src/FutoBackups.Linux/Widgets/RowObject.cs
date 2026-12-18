namespace FutoBackups.Linux.Widgets;

[GObject.Subclass<GObject.Object>]
public partial class RowObject
{
    public object? Value { get; set; }

    public static RowObject For(object value)
    {
        var row = NewWithProperties([]);
        row.Value = value;
        return row;
    }
}
