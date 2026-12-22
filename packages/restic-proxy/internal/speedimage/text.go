package speedimage

import (
	"embed"
	"errors"
	"fmt"
	"image/color"

	"golang.org/x/image/font"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
)

//go:embed assets/*.ttf assets/*.png
var assets embed.FS

type typeface struct {
	font   *sfnt.Font
	buffer sfnt.Buffer
	units  fixed.Int26_6
}

type typefaces struct {
	regular, medium, semiBold, bold *typeface
}

func loadTypefaces() (typefaces, error) {
	var faces typefaces
	for name, face := range map[string]**typeface{
		"Regular":  &faces.regular,
		"Medium":   &faces.medium,
		"SemiBold": &faces.semiBold,
		"Bold":     &faces.bold,
	} {
		data, err := assets.ReadFile("assets/Inter-" + name + ".ttf")
		if err != nil {
			return typefaces{}, err
		}

		parsed, err := sfnt.Parse(data)
		if err != nil {
			return typefaces{}, err
		}

		*face = &typeface{font: parsed, units: fixed.Int26_6(parsed.UnitsPerEm())}
	}

	return faces, nil
}

type align float64

const (
	alignLeft   align = 0
	alignCenter align = 0.5
	alignRight  align = 1
)

type textStyle struct {
	face    *typeface
	size    float64
	spacing float64
	align   align
	paint   color.Color
}

func (style textStyle) scaled(factor float64) textStyle {
	style.size *= factor
	style.spacing *= factor
	return style
}

type placedGlyph struct {
	index sfnt.GlyphIndex
	x     float64
}

func (style textStyle) layout(text string) ([]placedGlyph, float64, error) {
	face := style.face
	scale := style.size / float64(face.units)
	glyphs := make([]placedGlyph, 0, len(text))
	width := 0.0

	for _, char := range text {
		index, err := face.font.GlyphIndex(&face.buffer, char)
		if err != nil {
			return nil, 0, err
		}
		if index == 0 {
			return nil, 0, fmt.Errorf("the embedded font has no %q", char)
		}

		if len(glyphs) > 0 {
			kern, err := face.font.Kern(&face.buffer, glyphs[len(glyphs)-1].index, index, face.units, font.HintingNone)
			if err != nil && !errors.Is(err, sfnt.ErrNotFound) {
				return nil, 0, err
			}
			width += float64(kern) * scale
		}

		advance, err := face.font.GlyphAdvance(&face.buffer, index, face.units, font.HintingNone)
		if err != nil {
			return nil, 0, err
		}

		glyphs = append(glyphs, placedGlyph{index: index, x: width})
		width += float64(advance)*scale + style.spacing
	}

	return glyphs, width, nil
}

func (c *canvas) text(style textStyle, x, baseline float64, text string) (float64, error) {
	glyphs, width, err := style.layout(text)
	if err != nil {
		return 0, err
	}

	face := style.face
	scale := style.size / float64(face.units)
	left := x - width*float64(style.align)

	for _, glyph := range glyphs {
		segments, err := face.font.LoadGlyph(&face.buffer, glyph.index, face.units, nil)
		if err != nil {
			return 0, err
		}

		place := func(p fixed.Point26_6) point {
			return point{left + glyph.x + float64(p.X)*scale, baseline + float64(p.Y)*scale}
		}
		for _, segment := range segments {
			switch segment.Op {
			case sfnt.SegmentOpMoveTo:
				c.moveTo(place(segment.Args[0]))
			case sfnt.SegmentOpLineTo:
				c.lineTo(place(segment.Args[0]))
			case sfnt.SegmentOpQuadTo:
				c.quadTo(place(segment.Args[0]), place(segment.Args[1]))
			}
		}
	}

	c.fill(style.paint)
	return left + width, nil
}
