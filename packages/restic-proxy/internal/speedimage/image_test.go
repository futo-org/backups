package speedimage

import (
	"bytes"
	"encoding/binary"
	"errors"
	"flag"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"restic-proxy/internal/client"

	"golang.org/x/image/draw"
)

var update = flag.Bool("update", false, "rewrite the reference images")

func TestMain(m *testing.M) {
	time.Local = time.UTC
	flag.Parse()
	os.Exit(m.Run())
}

type bar struct {
	connections int
	mbps        float64
}

func measurement(limitMbps int64, bars ...bar) *client.SpeedTestMeasurement {
	measured := &client.SpeedTestMeasurement{MaxBitsPerSecond: limitMbps * 1e6}
	for _, b := range bars {
		measured.Stages = append(measured.Stages, client.SpeedTestStageResult{
			Connections: b.connections, BitsPerSecond: int64(b.mbps * 1e6), Capped: b.mbps >= 0.95*float64(limitMbps),
		})
	}
	return measured
}

func withLatency(measured *client.SpeedTestMeasurement, rttMs, jitterMs float64) *client.SpeedTestMeasurement {
	measured.RttMs, measured.JitterMs = &rttMs, &jitterMs
	return measured
}

func underLoad(measured *client.SpeedTestMeasurement, rttMs float64) *client.SpeedTestMeasurement {
	measured.LoadedRttMs = &rttMs
	return measured
}

func result(upload, download *client.SpeedTestMeasurement) client.SpeedTestResult {
	return client.SpeedTestResult{CreatedAt: time.Date(2026, time.December, 22, 12, 0, 0, 0, time.UTC), Upload: upload, Download: download}
}

func composed(t *testing.T, r client.SpeedTestResult, theme string) *image.RGBA {
	t.Helper()
	pixels, err := compose(r, Themes[theme])
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return pixels
}

func render(t *testing.T, r client.SpeedTestResult, theme string) []byte {
	t.Helper()
	var encoded bytes.Buffer
	if err := Render(&encoded, r, Themes[theme]); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return encoded.Bytes()
}

func decode(t *testing.T, encoded []byte) *image.RGBA {
	t.Helper()
	decoded, err := png.Decode(bytes.NewReader(encoded))
	if err != nil {
		t.Fatal(err)
	}
	if size := decoded.Bounds().Size(); size != image.Pt(1200, 630) {
		t.Fatalf("expected 1200x630, got %s", size)
	}

	pixels := image.NewRGBA(decoded.Bounds())
	draw.Draw(pixels, pixels.Bounds(), decoded, image.Point{}, draw.Src)
	return pixels
}

func TestRender_MatchesTheReferenceImages(t *testing.T) {
	t.Parallel()
	cases := map[string]client.SpeedTestResult{
		"slow":   result(measurement(10_000, bar{4, 9.1}, bar{8, 9.4}, bar{16, 9.3}, bar{32, 8.8}), measurement(10_000, bar{4, 38.2}, bar{8, 47.5}, bar{16, 49.1}, bar{32, 48.7})),
		"fast":   result(underLoad(withLatency(measurement(10_000, bar{4, 412}, bar{8, 731}, bar{16, 938}, bar{32, 926}), 23.4, 1.4), 85.2), underLoad(measurement(10_000, bar{4, 655}, bar{8, 941}, bar{16, 939}, bar{32, 933}), 40.1)),
		"capped": result(withLatency(measurement(10_000, bar{4, 6200}, bar{8, 9780}), 0.8, 0.1), measurement(10_000, bar{4, 4900}, bar{8, 7600}, bar{16, 8700}, bar{32, 8600})),
		"five":   result(measurement(10_000, bar{4, 61.7}, bar{8, 80.2}, bar{16, 86.9}, bar{24, 88.4}, bar{32, 87.6}), measurement(10_000, bar{4, 233}, bar{8, 398}, bar{16, 497}, bar{24, 512}, bar{32, 508})),
	}

	for name, r := range cases {
		for theme := range Themes {
			t.Run(name+"-"+theme, func(t *testing.T) {
				t.Parallel()
				encoded := render(t, r, theme)
				reference := filepath.Join("testdata", name+"-"+theme+".png")
				if *update {
					if err := os.WriteFile(reference, encoded, 0o600); err != nil {
						t.Fatal(err)
					}
				}

				expected, err := os.ReadFile(reference)
				if err != nil {
					t.Fatal(err)
				}
				if share := differingShare(decode(t, encoded), decode(t, expected)); share > 0.0005 {
					t.Errorf("%.3f%% of the colour values differ from %s", share*100, reference)
				}
				expectOnlyImageChunks(t, encoded)
			})
		}
	}
}

func differingShare(actual, expected *image.RGBA) float64 {
	const tolerance = 8

	differing := 0
	for i := range actual.Pix {
		if difference := int(actual.Pix[i]) - int(expected.Pix[i]); difference > tolerance || difference < -tolerance {
			differing++
		}
	}

	return float64(differing) / float64(len(actual.Pix))
}

func expectOnlyImageChunks(t *testing.T, encoded []byte) {
	t.Helper()
	allowed := map[string]bool{"IHDR": true, "PLTE": true, "IDAT": true, "IEND": true}
	rest := encoded[8:]
	for len(rest) > 0 {
		length := binary.BigEndian.Uint32(rest)
		if kind := string(rest[4:8]); !allowed[kind] {
			t.Errorf("unexpected PNG chunk %s", kind)
		}
		rest = rest[12+length:]
	}
}

func TestRender_StaysInsideItsColumns(t *testing.T) {
	t.Parallel()
	longest := bar{32, 888}
	cases := map[string]*client.SpeedTestMeasurement{
		"one stage":           measurement(10_000, longest),
		"two stages":          measurement(10_000, bar{16, 800}, longest),
		"three stages":        measurement(10_000, bar{8, 400}, bar{16, 800}, longest),
		"five stages":         measurement(10_000, bar{4, 200}, bar{8, 400}, bar{16, 800}, longest, bar{64, 880}),
		"more than five":      measurement(10_000, bar{1, 50}, bar{2, 100}, bar{4, 200}, bar{8, 400}, bar{16, 800}, longest, bar{48, 880}, bar{64, 885}),
		"10+ Gbps":            measurement(10_000, bar{4, 9_900}),
		"100+ Mbps":           measurement(100, bar{4, 99}),
		"9.9 Mbps":            measurement(10_000, bar{4, 9.9}),
		"mixed units":         measurement(10_000, bar{4, 420}, bar{8, 1_300}),
		"nothing got through": measurement(10_000, bar{4, 0}, bar{8, 0}),
	}

	for name, measured := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			picture := composed(t, result(measured, measured), "dark")
			background := picture.RGBAAt(0, 0)
			for _, margin := range []image.Rectangle{
				image.Rect(0, 110, 56, 580), image.Rect(596, 110, 632, 580), image.Rect(1172, 110, 1200, 525),
			} {
				for y := margin.Min.Y; y < margin.Max.Y; y++ {
					for x := margin.Min.X; x < margin.Max.X; x++ {
						if picture.RGBAAt(x, y) != background {
							t.Fatalf("something is drawn in the margin at %d,%d", x, y)
						}
					}
				}
			}
		})
	}
}

func TestRender_TheLongestLatencyStaysClearOfTheLogo(t *testing.T) {
	t.Parallel()
	measured := measurement(10_000, bar{4, 100})
	without := composed(t, result(measured, measured), "dark")
	with := composed(t, result(withLatency(measurement(10_000, bar{4, 100}), 2500, 2500), measured), "dark")

	header := image.Rect(marginLeft, 40, marginLeft+440, 110)
	for y := header.Min.Y; y < header.Max.Y; y++ {
		for x := header.Min.X; x < header.Max.X; x++ {
			if with.RGBAAt(x, y) != without.RGBAAt(x, y) {
				t.Fatalf("the latency reaches the logo at %d,%d", x, y)
			}
		}
	}
}

func TestRender_EveryDateCanBeDrawn(t *testing.T) {
	t.Parallel()
	for month := range 12 {
		r := result(measurement(10_000, bar{4, 1}), measurement(10_000, bar{4, 1}))
		r.CreatedAt = time.Date(2030, time.Month(month+1), 14+month, 12, 0, 0, 0, time.UTC)
		t.Run(r.CreatedAt.Month().String(), func(t *testing.T) {
			t.Parallel()
			composed(t, r, "light")
		})
	}
}

func TestRender_NeedsBothDirections(t *testing.T) {
	measured := measurement(10_000, bar{4, 100})
	for name, r := range map[string]client.SpeedTestResult{
		"no download":          result(measured, nil),
		"no upload":            result(nil, measured),
		"download has no bars": result(measured, measurement(10_000)),
	} {
		t.Run(name, func(t *testing.T) {
			var encoded bytes.Buffer
			if err := Render(&encoded, r, Themes["dark"]); !errors.Is(err, ErrMissingDirection) {
				t.Errorf("expected ErrMissingDirection, got %v", err)
			}
			if encoded.Len() != 0 {
				t.Error("expected no image")
			}
		})
	}
}
