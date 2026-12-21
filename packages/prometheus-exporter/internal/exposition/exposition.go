package exposition

import (
	"bufio"
	"io"
	"strconv"
)

const ContentType = "text/plain; version=0.0.4; charset=utf-8"

type Label struct {
	Name  string
	Value string
}

type Sample struct {
	Labels []Label
	Value  float64
}

type Gauge struct {
	Name    string
	Help    string
	Samples []Sample
}

func Write(w io.Writer, gauges []Gauge) error {
	b := bufio.NewWriter(w)
	var line []byte
	for _, g := range gauges {
		line = appendHeader(line[:0], g)
		if _, err := b.Write(line); err != nil {
			return err
		}
		for _, s := range g.Samples {
			line = appendSample(line[:0], g.Name, s)
			if _, err := b.Write(line); err != nil {
				return err
			}
		}
	}
	return b.Flush()
}

func appendHeader(dst []byte, g Gauge) []byte {
	dst = append(dst, "# HELP "...)
	dst = append(dst, g.Name...)
	dst = append(dst, ' ')
	dst = appendEscaped(dst, g.Help, false)
	dst = append(dst, "\n# TYPE "...)
	dst = append(dst, g.Name...)
	return append(dst, " gauge\n"...)
}

func appendSample(dst []byte, name string, s Sample) []byte {
	dst = append(dst, name...)
	if len(s.Labels) > 0 {
		dst = append(dst, '{')
		for i, l := range s.Labels {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = append(dst, l.Name...)
			dst = append(dst, `="`...)
			dst = appendEscaped(dst, l.Value, true)
			dst = append(dst, '"')
		}
		dst = append(dst, '}')
	}
	dst = append(dst, ' ')
	dst = strconv.AppendFloat(dst, s.Value, 'f', -1, 64)
	return append(dst, '\n')
}

func appendEscaped(dst []byte, s string, quotes bool) []byte {
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case c == '\\':
			dst = append(dst, `\\`...)
		case c == '\n':
			dst = append(dst, `\n`...)
		case c == '"' && quotes:
			dst = append(dst, `\"`...)
		default:
			dst = append(dst, c)
		}
	}
	return dst
}
