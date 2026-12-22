package otel

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"speed-test/internal/config"

	collectorpb "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	"google.golang.org/protobuf/proto"
)

type export struct {
	path    string
	metrics *collectorpb.ExportMetricsServiceRequest
}

func (e export) total(name string) int64 {
	var total int64
	for _, resource := range e.metrics.GetResourceMetrics() {
		for _, scope := range resource.GetScopeMetrics() {
			for _, metric := range scope.GetMetrics() {
				for _, point := range metric.GetSum().GetDataPoints() {
					if metric.GetName() == name {
						total += point.GetAsInt()
					}
				}
			}
		}
	}
	return total
}

func TestMetricsReachTheCollector(t *testing.T) {
	exports := make(chan export, 4)
	collector := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		e := export{r.URL.Path, &collectorpb.ExportMetricsServiceRequest{}}
		if err := proto.Unmarshal(body, e.metrics); err != nil {
			t.Errorf("undecodable export: %v", err)
		}
		exports <- e
	}))
	defer collector.Close()

	u, _ := url.Parse(collector.URL)
	provider, err := SetupMeterProvider(context.Background(), config.Config{
		OTLPMetricsEndpoint: u.Host,
		OTLPMetricsURLPath:  "/opentelemetry/v1/metrics",
		OTLPMetricsInterval: time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	counter, _ := provider.Meter("test").Int64Counter("tests")
	counter.Add(context.Background(), 1)
	if err := provider.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}

	select {
	case e := <-exports:
		if e.path != "/opentelemetry/v1/metrics" {
			t.Errorf("exported to %s", e.path)
		}
		if got := e.total("tests"); got != 1 {
			t.Errorf("exported a count of %d, want 1", got)
		}
	default:
		t.Error("shutdown lost the last metrics")
	}
}
