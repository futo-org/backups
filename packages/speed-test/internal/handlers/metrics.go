package handlers

import (
	"context"
	"fmt"

	"speed-test/internal/measure"
	"speed-test/internal/session"

	"go.opentelemetry.io/otel/attribute"
	otelmetric "go.opentelemetry.io/otel/metric"
)

type Metrics struct {
	tests otelmetric.Int64Counter
}

func NewMetrics(meter otelmetric.Meter) (*Metrics, error) {
	tests, err := meter.Int64Counter("speed_test.tests",
		otelmetric.WithDescription("Speed tests ended, by how they ended"))
	if err != nil {
		return nil, fmt.Errorf("creating tests counter: %w", err)
	}
	return &Metrics{tests: tests}, nil
}

func (m *Metrics) RecordOutcome(direction measure.Direction, outcome session.Outcome) {
	if m == nil {
		return
	}
	m.tests.Add(context.Background(), 1, otelmetric.WithAttributes(
		attribute.String("direction", string(direction)),
		attribute.String("outcome", string(outcome)),
	))
}

func ObserveTraffic(meter otelmetric.Meter, tests *session.Registry) error {
	bytes, err := meter.Int64ObservableCounter("speed_test.bytes",
		otelmetric.WithDescription("Speed test bytes received (upload) and sent (download)"),
		otelmetric.WithUnit("By"))
	if err != nil {
		return fmt.Errorf("creating bytes counter: %w", err)
	}
	speed, err := meter.Int64ObservableGauge("speed_test.bits_per_second",
		otelmetric.WithDescription("Speed test traffic over the last second"),
		otelmetric.WithUnit("bit/s"))
	if err != nil {
		return fmt.Errorf("creating bits_per_second gauge: %w", err)
	}
	peak, err := meter.Int64ObservableGauge("speed_test.peak_bits_per_second",
		otelmetric.WithDescription("Speed test traffic in the fastest second of the last minute"),
		otelmetric.WithUnit("bit/s"))
	if err != nil {
		return fmt.Errorf("creating peak_bits_per_second gauge: %w", err)
	}
	running, err := meter.Int64ObservableGauge("speed_test.running",
		otelmetric.WithDescription("Speed tests running now"))
	if err != nil {
		return fmt.Errorf("creating running gauge: %w", err)
	}

	_, err = meter.RegisterCallback(func(_ context.Context, observer otelmetric.Observer) error {
		for _, direction := range measure.Directions {
			label := otelmetric.WithAttributes(attribute.String("direction", string(direction)))
			observer.ObserveInt64(bytes, tests.Traffic(direction).Total(), label)
			observer.ObserveInt64(speed, tests.Traffic(direction).BitsPerSecond(), label)
			observer.ObserveInt64(peak, tests.Traffic(direction).PeakBitsPerSecond(), label)
			observer.ObserveInt64(running, int64(tests.Running(direction)), label)
		}
		return nil
	}, bytes, speed, peak, running)
	if err != nil {
		return fmt.Errorf("registering traffic metrics: %w", err)
	}
	return nil
}
