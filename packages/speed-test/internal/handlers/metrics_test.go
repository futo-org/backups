package handlers

import (
	"context"
	"net/http"
	"reflect"
	"testing"
	"time"

	"speed-test/internal/measure"
	"speed-test/internal/session"

	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
)

func collect(t *testing.T, reader *sdkmetric.ManualReader) map[string][]metricdata.DataPoint[int64] {
	t.Helper()
	var collected metricdata.ResourceMetrics
	if err := reader.Collect(context.Background(), &collected); err != nil {
		t.Fatal(err)
	}
	points := map[string][]metricdata.DataPoint[int64]{}
	for _, scope := range collected.ScopeMetrics {
		for _, metric := range scope.Metrics {
			switch data := metric.Data.(type) {
			case metricdata.Sum[int64]:
				points[metric.Name] = data.DataPoints
			case metricdata.Gauge[int64]:
				points[metric.Name] = data.DataPoints
			}
		}
	}
	return points
}

func TestMetricsCarryNoUserLabels(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	meter := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)).Meter("test")
	metrics, err := NewMetrics(meter)
	if err != nil {
		t.Fatal(err)
	}
	srv := startService(t, newFakeYuccaAPI(t, 30*time.Second), 1_000_000_000)
	if err := ObserveTraffic(meter, srv.Tests); err != nil {
		t.Fatal(err)
	}

	c := newClient(t, srv.url, measure.Upload, shortStage, 1_000_000_000, nil)
	c.start()
	c.call(http.MethodPost, "/v1/upload", "seven")
	metrics.RecordOutcome(measure.Upload, session.OutcomeIdle)

	upload := attribute.String("direction", "upload")
	want := map[string]struct {
		attributes attribute.Set
		value      int64
	}{
		"speed_test.tests":                {attribute.NewSet(upload, attribute.String("outcome", "idle")), 1},
		"speed_test.bytes":                {attribute.NewSet(upload), int64(len(`"seven"`))},
		"speed_test.bits_per_second":      {attribute.NewSet(upload), 0},
		"speed_test.peak_bits_per_second": {attribute.NewSet(upload), 0},
		"speed_test.running":              {attribute.NewSet(upload), 1},
	}
	points := collect(t, reader)
	if len(points) != len(want) {
		t.Errorf("exported %v", reflect.ValueOf(points).MapKeys())
	}
	allowed := map[attribute.Key]bool{"direction": true, "outcome": true}
	for name, series := range points {
		for _, point := range series {
			for _, label := range point.Attributes.ToSlice() {
				if !allowed[label.Key] {
					t.Errorf("%s has the label %s", name, label.Key)
				}
			}
		}
	}
	for name, expected := range want {
		found := false
		for _, point := range points[name] {
			if point.Attributes == expected.attributes {
				found = point.Value == expected.value
			}
		}
		if !found {
			t.Errorf("%s: got %+v", name, points[name])
		}
	}
}
