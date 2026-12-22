package speedimage

import (
	"image"
	"image/color"
	"math"

	"golang.org/x/image/draw"
	"golang.org/x/image/vector"
)

type point struct{ x, y float64 }

type curve struct {
	starts       bool
	control, end point
}

type canvas struct {
	pixels *image.RGBA
	shape  vector.Rasterizer
	path   []curve
}

func newCanvas(width, height int, background color.Color) *canvas {
	pixels := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(pixels, pixels.Bounds(), image.NewUniform(background), image.Point{}, draw.Src)
	return &canvas{pixels: pixels}
}

func (c *canvas) moveTo(p point) { c.path = append(c.path, curve{starts: true, control: p, end: p}) }

func (c *canvas) lineTo(p point) { c.path = append(c.path, curve{control: p, end: p}) }

func (c *canvas) quadTo(control, end point) {
	c.path = append(c.path, curve{control: control, end: end})
}

func (c *canvas) fill(paint color.Color) {
	area := c.pathBounds().Intersect(c.pixels.Bounds())
	offset := func(p point) (float32, float32) {
		return float32(p.x - float64(area.Min.X)), float32(p.y - float64(area.Min.Y))
	}

	c.shape.Reset(area.Dx(), area.Dy())
	for _, segment := range c.path {
		x, y := offset(segment.end)
		if segment.starts {
			c.shape.ClosePath()
			c.shape.MoveTo(x, y)
			continue
		}
		if segment.control == segment.end {
			c.shape.LineTo(x, y)
			continue
		}
		controlX, controlY := offset(segment.control)
		c.shape.QuadTo(controlX, controlY, x, y)
	}
	c.shape.ClosePath()

	c.shape.Draw(c.pixels, area, image.NewUniform(paint), image.Point{})
	c.path = c.path[:0]
}

func (c *canvas) pathBounds() image.Rectangle {
	var bounds image.Rectangle
	for _, segment := range c.path {
		for _, p := range []point{segment.control, segment.end} {
			x, y := int(math.Floor(p.x)), int(math.Floor(p.y))
			bounds = bounds.Union(image.Rect(x, y, x+1, y+1))
		}
	}

	return bounds
}

func (c *canvas) polygon(points ...point) {
	c.moveTo(points[0])
	for _, p := range points[1:] {
		c.lineTo(p)
	}
}

func (c *canvas) roundedStroke(width float64, points ...point) {
	for i := 1; i < len(points); i++ {
		c.capsule(points[i-1], points[i], width/2)
	}
}

func (c *canvas) capsule(from, to point, radius float64) {
	const capSegments = 48

	angle := math.Atan2(to.y-from.y, to.x-from.x) - math.Pi/2
	outline := make([]point, 0, 2*(capSegments+1))
	for _, end := range []point{to, from} {
		for i := range capSegments + 1 {
			sin, cos := math.Sincos(angle + math.Pi*float64(i)/capSegments)
			outline = append(outline, point{end.x + radius*cos, end.y + radius*sin})
		}
		angle += math.Pi
	}
	c.polygon(outline...)
}

func (c *canvas) roundedTopBar(x, y, width, bottom, radius float64) {
	c.moveTo(point{x, bottom})
	c.lineTo(point{x, y + radius})
	c.quadTo(point{x, y}, point{x + radius, y})
	c.lineTo(point{x + width - radius, y})
	c.quadTo(point{x + width, y}, point{x + width, y + radius})
	c.lineTo(point{x + width, bottom})
}

func (c *canvas) picture(source image.Image, left, top, height int) {
	bounds := source.Bounds()
	width := float64(height) * float64(bounds.Dx()) / float64(bounds.Dy())
	target := image.Rect(left, top, left+int(math.Round(width)), top+height)
	draw.CatmullRom.Scale(c.pixels, target, source, bounds, draw.Over, nil)
}
