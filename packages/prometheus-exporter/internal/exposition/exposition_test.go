package exposition

import (
	"strings"
	"testing"
)

func write(t *testing.T, gauges []Gauge) string {
	t.Helper()
	var b strings.Builder
	if err := Write(&b, gauges); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestWrite(t *testing.T) {
	got := write(t, []Gauge{
		{Name: "a_bytes", Help: "Size", Samples: []Sample{{Labels: []Label{{"id", "1"}, {"name", "x"}}, Value: 1_000_000_000}}},
		{Name: "b_seconds", Help: "When", Samples: []Sample{{Value: 1797724800.5}}},
		{Name: "c", Help: "Empty"},
	})
	want := strings.Join([]string{
		"# HELP a_bytes Size",
		"# TYPE a_bytes gauge",
		`a_bytes{id="1",name="x"} 1000000000`,
		"# HELP b_seconds When",
		"# TYPE b_seconds gauge",
		"b_seconds 1797724800.5",
		"# HELP c Empty",
		"# TYPE c gauge",
		"",
	}, "\n")
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestWriteEscapes(t *testing.T) {
	got := write(t, []Gauge{{
		Name:    "x",
		Help:    "a\\b\nc",
		Samples: []Sample{{Labels: []Label{{"name", "\"q\" \\ \n"}}, Value: 1}},
	}})
	want := "# HELP x a\\\\b\\nc\n# TYPE x gauge\nx{name=\"\\\"q\\\" \\\\ \\n\"} 1\n"
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
