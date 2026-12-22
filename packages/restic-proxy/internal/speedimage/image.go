package speedimage

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"strconv"

	"restic-proxy/internal/client"
)

const (
	imageWidth  = 1200
	imageHeight = 630

	marginLeft      = 64
	downloadLeft    = 640
	columnWidth     = 528
	headerBaseline  = 83
	headerGap       = 44
	nameGap         = 24
	chartBottom     = 500
	chartHeight     = 92
	maxBarWidth     = 64
	barGap          = 24
	barRadius       = 6
	minBarHeight    = 6
	arrowScale      = 40.0 / 24
	arrowStroke     = 2.6 * arrowScale
	arrowTop        = 160
	hillStroke      = 60
	headlineSpacing = -6
)

var (
	ErrMissingDirection = errors.New("the result needs both an upload and a download")

	uploadArrow   = [][]point{{{12, 20}, {12, 5}}, {{5, 12}, {12, 5}, {19, 12}}}
	downloadArrow = [][]point{{{12, 4}, {12, 19}}, {{5, 12}, {12, 19}, {19, 12}}}
)

type Theme struct {
	background, farHill, nearHill, ink, muted, bar, highlight, baseline color.Color
	logo                                                                string
}

var Themes = map[string]Theme{
	"dark": {
		background: rgb(0x1e1b19), farHill: rgb(0x28211d), nearHill: rgb(0x30261f), ink: rgb(0xfaf8f4), muted: rgb(0xb8aea5),
		bar: rgb(0x8f6443), highlight: rgb(0xffb77b), baseline: rgb(0x4a4038), logo: "futo-backups-logo-dark.png",
	},
	"light": {
		background: rgb(0xfdf8f2), farHill: rgb(0xf8ecdf), nearHill: rgb(0xf5e5d4), ink: rgb(0x221d19), muted: rgb(0x6f635a),
		bar: rgb(0xa86f3e), highlight: rgb(0xb95201), baseline: rgb(0xdccbbb), logo: "futo-backups-logo.png",
	},
}

func rgb(hex uint32) color.Color {
	return color.RGBA{R: uint8(hex >> 16), G: uint8(hex >> 8), B: uint8(hex), A: 0xff}
}

type renderer struct {
	*canvas
	theme Theme
	faces typefaces
}

func Render(writer io.Writer, result client.SpeedTestResult, theme Theme) error {
	pixels, err := compose(result, theme)
	if err != nil {
		return err
	}

	encoder := png.Encoder{CompressionLevel: png.BestCompression}
	return encoder.Encode(writer, pixels)
}

func compose(result client.SpeedTestResult, theme Theme) (*image.RGBA, error) {
	if !measured(result.Upload) || !measured(result.Download) {
		return nil, ErrMissingDirection
	}

	faces, err := loadTypefaces()
	if err != nil {
		return nil, fmt.Errorf("could not load the fonts: %w", err)
	}

	r := renderer{canvas: newCanvas(imageWidth, imageHeight, theme.background), theme: theme, faces: faces}
	r.hills()

	if err := r.header(result.CreatedAt.Local().Format("2 Jan 2006"), formatLatency(*result.Upload, *result.Download)); err != nil {
		return nil, err
	}
	if err := r.column(marginLeft, "Upload", uploadArrow, *result.Upload); err != nil {
		return nil, err
	}
	if err := r.column(downloadLeft, "Download", downloadArrow, *result.Download); err != nil {
		return nil, err
	}

	return r.pixels, nil
}

func measured(measurement *client.SpeedTestMeasurement) bool {
	return measurement != nil && len(measurement.Stages) > 0
}

func (r renderer) hills() {
	r.hill(r.theme.farHill, point{640, 800}, point{900, 590}, point{1160, 800})
	r.hill(r.theme.nearHill, point{900, 800}, point{1120, 560}, point{1340, 800})
}

func (r renderer) hill(paint color.Color, left, peak, right point) {
	r.polygon(left, peak, right)
	r.roundedStroke(hillStroke, left, peak, right, left)
	r.fill(paint)
}

func (r renderer) header(date, latency string) error {
	encoded, err := assets.ReadFile("assets/" + r.theme.logo)
	if err != nil {
		return err
	}

	logo, err := png.Decode(bytes.NewReader(encoded))
	if err != nil {
		return err
	}
	r.picture(logo, marginLeft, 48, 52)

	style := textStyle{face: r.faces.regular, size: 26, paint: r.theme.muted, align: alignRight}
	if _, err := r.text(style, imageWidth-marginLeft, headerBaseline, date); err != nil {
		return err
	}

	_, dateWidth, err := style.layout(date)
	if err != nil {
		return err
	}
	style.paint = r.theme.ink
	_, err = r.text(style, imageWidth-marginLeft-dateWidth-headerGap, headerBaseline, latency)
	return err
}

func (r renderer) column(left float64, name string, arrow [][]point, measurement client.SpeedTestMeasurement) error {
	r.arrow(left-4, arrow)
	label := textStyle{face: r.faces.medium, size: 34, paint: r.theme.muted}
	nameEnd, err := r.text(label, left+46, 192, name)
	if err != nil {
		return err
	}
	if measurement.LoadedRttMs != nil {
		style := textStyle{face: r.faces.regular, size: 26, paint: r.theme.muted}
		if _, err := r.text(style, nameEnd+nameGap, 192, formatRtt(*measurement.LoadedRttMs)); err != nil {
			return err
		}
	}

	best := fastest(measurement.Stages)
	unit := unitOf(shownBitsPerSecond(measurement.Stages[best], measurement.MaxBitsPerSecond))
	if err := r.headline(left, unit.formatStage(measurement.Stages[best], measurement.MaxBitsPerSecond), unit.name); err != nil {
		return err
	}

	return r.chart(left, measurement, best, unit)
}

func fastest(stages []client.SpeedTestStageResult) int {
	best := 0
	for i, stage := range stages {
		if stage.BitsPerSecond > stages[best].BitsPerSecond {
			best = i
		}
	}

	return best
}

func (r renderer) arrow(left float64, lines [][]point) {
	for _, line := range lines {
		scaled := make([]point, len(line))
		for i, p := range line {
			scaled[i] = point{left + p.x*arrowScale, arrowTop + p.y*arrowScale}
		}
		r.roundedStroke(arrowStroke, scaled...)
	}
	r.fill(r.theme.highlight)
}

func (r renderer) headline(left float64, number, unit string) error {
	const baseline, unitGap = 340, 20

	numberStyle := textStyle{face: r.faces.bold, size: 164, spacing: headlineSpacing, paint: r.theme.ink}
	unitStyle := textStyle{face: r.faces.semiBold, size: 54, paint: r.theme.highlight}
	_, numberWidth, err := numberStyle.layout(number)
	if err != nil {
		return err
	}
	_, unitWidth, err := unitStyle.layout(unit)
	if err != nil {
		return err
	}

	scale := min(1, columnWidth/(numberWidth+unitGap+unitWidth))
	end, err := r.text(numberStyle.scaled(scale), left-6, baseline, number)
	if err != nil {
		return err
	}

	_, err = r.text(unitStyle.scaled(scale), end+unitGap*scale, baseline, unit)
	return err
}

func (r renderer) chart(left float64, measurement client.SpeedTestMeasurement, best int, unit unit) error {
	bars := float64(len(measurement.Stages))
	barWidth := min(maxBarWidth, (columnWidth-barGap*(bars-1))/bars)
	top := float64(max(1, measurement.Stages[best].BitsPerSecond))

	valueStyle := textStyle{face: r.faces.semiBold, size: 22, align: alignCenter}
	countStyle := textStyle{face: r.faces.medium, size: 22, align: alignCenter, paint: r.theme.muted}

	for i, stage := range measurement.Stages {
		barPaint, valuePaint := r.theme.bar, r.theme.muted
		if i == best {
			barPaint, valuePaint = r.theme.highlight, r.theme.ink
		}

		x := left + float64(i)*(barWidth+barGap)
		y := chartBottom - max(minBarHeight, chartHeight*float64(stage.BitsPerSecond)/top)
		r.roundedTopBar(x, y, barWidth, chartBottom, barRadius)
		r.fill(barPaint)

		valueStyle.paint = valuePaint
		if _, err := r.text(valueStyle, x+barWidth/2, y-10, unit.formatStage(stage, measurement.MaxBitsPerSecond)); err != nil {
			return err
		}
		if _, err := r.text(countStyle, x+barWidth/2, chartBottom+30, strconv.Itoa(stage.Connections)); err != nil {
			return err
		}
	}

	right := left + bars*barWidth + (bars-1)*barGap
	r.polygon(point{left, chartBottom}, point{right, chartBottom}, point{right, chartBottom + 2}, point{left, chartBottom + 2})
	r.fill(r.theme.baseline)

	_, err := r.text(textStyle{face: r.faces.regular, size: 22, paint: r.theme.muted}, left, chartBottom+64, "connections")
	return err
}
