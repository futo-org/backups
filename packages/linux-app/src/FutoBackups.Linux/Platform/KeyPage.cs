namespace FutoBackups.Linux.Platform;

public sealed record KeyPageBlock(string Text, string Font, double Top, double Height, Pango.Layout Layout)
{
    public double TextTop => Top + ((Height - TextHeight) / 2);

    public double TextHeight
    {
        get
        {
            Layout.GetSize(out _, out var height);
            return (double)height / Pango.Constants.SCALE;
        }
    }

    public double TextWidth
    {
        get
        {
            Layout.GetSize(out var width, out _);
            return (double)width / Pango.Constants.SCALE;
        }
    }

    public double Bottom => Top + Height;
}

public sealed record KeyPageLayout(IReadOnlyList<KeyPageBlock> Blocks, double Scale);

public static class KeyPage
{
    public const double Margin = 54;
    public const double Gap = 18;
    public const double KeyLineSpacing = 25.5;
    public const string TitleFont = "Sans Semibold 18";
    public const string KeyFont = "Monospace 15";
    public const string FooterFont = "Sans 10.5";
    public const int Pages = 1;

    private const double PointsPerInch = 72;

    public static KeyPageLayout Layout(Cairo.Context context, double pageWidth, double pageHeight, string title, IReadOnlyList<string> lines, string footer)
    {
        var keys = lines.Select(line => Block(context, line, KeyFont, null, 0, KeyLineSpacing)).ToList();
        var layoutWidth = Math.Max(pageWidth, keys.Select(key => key.TextWidth).DefaultIfEmpty(0).Max() + (2 * Margin));
        var width = layoutWidth - (2 * Margin);
        var blocks = new List<KeyPageBlock>();
        var heading = Block(context, title, TitleFont, width, Margin, null);
        blocks.Add(heading);
        var top = heading.Bottom + Gap;
        foreach (var key in keys)
        {
            var placed = key with { Top = top };
            blocks.Add(placed);
            top = placed.Bottom;
        }

        var last = Block(context, footer, FooterFont, width, top + Gap, null);
        blocks.Add(last);
        var scale = Math.Min(1, Math.Min(pageWidth / layoutWidth, pageHeight / (last.Bottom + Margin)));
        return new KeyPageLayout(blocks, scale);
    }

    public static KeyPageLayout Draw(Cairo.Context context, double pageWidth, double pageHeight, string title, IReadOnlyList<string> lines, string footer)
    {
        var page = Layout(context, pageWidth, pageHeight, title, lines, footer);
        context.Save();
        context.Scale(page.Scale, page.Scale);
        context.SetSourceRgb(0, 0, 0);
        foreach (var block in page.Blocks)
        {
            context.MoveTo(Margin, block.TextTop);
            PangoCairo.Functions.ShowLayout(context, block.Layout);
        }

        context.Restore();
        return page;
    }

    private static KeyPageBlock Block(Cairo.Context context, string text, string font, double? width, double top, double? height)
    {
        var layout = PangoCairo.Functions.CreateLayout(context);
        PangoCairo.Functions.ContextSetResolution(layout.GetContext(), PointsPerInch);
        layout.ContextChanged();
        layout.SetFontDescription(Pango.Functions.FontDescriptionFromString(font));
        if (width is { } wrapped)
        {
            layout.SetWidth((int)(wrapped * Pango.Constants.SCALE));
            layout.SetWrap(Pango.WrapMode.WordChar);
        }

        layout.SetText(text, -1);
        var block = new KeyPageBlock(text, font, top, 0, layout);
        return block with { Height = height ?? block.TextHeight };
    }
}
