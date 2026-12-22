import { Attributes, Gauge } from '@opentelemetry/api';

export type Series = { value: number; attributes: Attributes };

// A gauge keeps exporting the last value of every series it has seen, so one that disappears is set to zero.
// Once is enough, and more would let old series use up the cardinality limit.
export class SeriesRecorder {
  private readonly active = new Map<Gauge, Map<string, Series>>();

  record(gauge: Gauge, series: Series[]) {
    const current = new Map(series.map((entry) => [JSON.stringify(entry.attributes), entry]));

    for (const { value, attributes } of current.values()) {
      gauge.record(value, attributes);
    }

    for (const [key, { attributes }] of this.active.get(gauge) ?? []) {
      if (!current.has(key)) {
        gauge.record(0, attributes);
      }
    }

    this.active.set(gauge, current);
  }
}
