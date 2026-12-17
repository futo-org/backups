using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class KeyPageTests
{
    private const string Key = "0123456789abcdeffedcba987654321000112233445566778899aabbccddeeff";
    private const int Overhang = 200;

    public KeyPageTests()
    {
        Cairo.Module.Initialize();
        Pango.Module.Initialize();
        PangoCairo.Module.Initialize();
    }

    public static TheoryData<double, double> Papers => new()
    {
        { 595.28, 841.89 },
        { 612, 792 },
    };

    public static TheoryData<double, double, bool> AllPapers => new()
    {
        { 595.28, 841.89, false },
        { 612, 792, false },
        { 209.76, 297.64, true },
        { 216, 360, true },
        { 175.75, 283.46, true },
        { 252, 144, true },
    };

    [Theory]
    [MemberData(nameof(Papers))]
    public void TheKeyPrintsOnOnePageWithTheWindowsLayoutInPoints(double width, double height)
    {
        var lines = RepositoryKeys.DisplayLines(Key);
        using var surface = new Cairo.ImageSurface(Cairo.Format.Argb32, (int)width, (int)height);
        using var context = new Cairo.Context(surface);

        var page = KeyPage.Layout(context, width, height, Text.KeyFileTitle, lines, Text.KeyKeepItSafe);
        var blocks = page.Blocks;

        Assert.Equal(1, KeyPage.Pages);
        Assert.Equal(1, page.Scale);
        Assert.Equal([Text.KeyFileTitle, .. lines, Text.KeyKeepItSafe], blocks.Select(block => block.Text));
        Assert.Equal(["Sans Semibold 18", .. lines.Select(_ => "Monospace 15"), "Sans 10.5"], blocks.Select(block => block.Font));
        Assert.Equal(KeyPage.Margin, blocks[0].Top);
        Assert.Equal(54, KeyPage.Margin);
        Assert.Equal(blocks[0].Bottom + KeyPage.Gap, blocks[1].Top, 3);
        for (var index = 1; index < lines.Length; index++)
        {
            Assert.Equal(25.5, blocks[index + 1].Top - blocks[index].Top, 3);
        }

        var footer = blocks[^1];
        Assert.Equal(blocks[^2].Bottom + KeyPage.Gap, footer.Top, 3);
        Assert.Equal((int)((width - (2 * KeyPage.Margin)) * Pango.Constants.SCALE), footer.Layout.GetWidth());
        Assert.InRange(footer.Bottom, footer.Top, height - KeyPage.Margin);
        Assert.Equal([18, .. lines.Select(_ => 15.0), 10.5], blocks.Select(block => (double)block.Layout.GetFontDescription()!.GetSize() / Pango.Constants.SCALE));
    }

    [Theory]
    [MemberData(nameof(AllPapers))]
    public void TheWholeKeyIsDrawnInsideThePaperAndOnlySmallPaperScalesItDown(double width, double height, bool scaled)
    {
        var lines = RepositoryKeys.DisplayLines(Key);
        using var surface = new Cairo.ImageSurface(Cairo.Format.Argb32, (int)width + Overhang, (int)height + Overhang);
        KeyPageLayout page;
        using (var context = new Cairo.Context(surface))
        {
            page = KeyPage.Draw(context, width, height, Text.KeyFileTitle, lines, Text.KeyKeepItSafe);
        }

        var inked = Inked(surface);

        Assert.Equal(lines, page.Blocks.Skip(1).Take(lines.Length).Select(block => block.Text));
        Assert.Equal(Key.ToUpperInvariant(), string.Concat(lines).Replace(" ", string.Empty, StringComparison.Ordinal));
        Assert.Equal(scaled, page.Scale < 1);
        Assert.NotEmpty(inked);
        Assert.InRange(inked.Max(pixel => pixel.X), 0, width - 1);
        Assert.InRange(inked.Max(pixel => pixel.Y), 0, height - 1);
        foreach (var block in page.Blocks.Skip(1).Take(lines.Length))
        {
            var top = (int)Math.Floor(block.TextTop * page.Scale);
            var bottom = (int)Math.Ceiling((block.TextTop + block.TextHeight) * page.Scale);
            var line = inked.Where(pixel => pixel.Y >= top && pixel.Y < bottom).ToList();
            Assert.Equal(block.Text, block.Layout.GetText());
            Assert.NotEmpty(line);
            Assert.InRange(line.Max(pixel => pixel.X) - line.Min(pixel => pixel.X), 0.9 * block.TextWidth * page.Scale, (block.TextWidth * page.Scale) + 2);
        }
    }

    [Fact]
    public void TheDrawnTextStaysInsideTheMargins()
    {
        const int width = 612;
        const int height = 792;
        using var surface = new Cairo.ImageSurface(Cairo.Format.Argb32, width, height);
        using (var context = new Cairo.Context(surface))
        {
            KeyPage.Draw(context, width, height, Text.KeyFileTitle, RepositoryKeys.DisplayLines(Key), Text.KeyKeepItSafe);
        }

        var inked = Inked(surface);

        Assert.NotEmpty(inked);
        Assert.InRange(inked.Min(pixel => pixel.X), 54, 60);
        Assert.InRange(inked.Max(pixel => pixel.X), 54, width - 54);
        Assert.InRange(inked.Min(pixel => pixel.Y), 54, 64);
        Assert.InRange(inked.Max(pixel => pixel.Y), 54, height - 54);
    }

    private static List<(int X, int Y)> Inked(Cairo.ImageSurface surface)
    {
        surface.Flush();
        var stride = surface.Stride;
        var pixels = surface.GetData();
        var inked = new List<(int X, int Y)>();
        for (var y = 0; y < surface.Height; y++)
        {
            for (var x = 0; x < surface.Width; x++)
            {
                if (pixels[(y * stride) + (x * 4) + 3] > 0)
                {
                    inked.Add((x, y));
                }
            }
        }

        return inked;
    }
}
