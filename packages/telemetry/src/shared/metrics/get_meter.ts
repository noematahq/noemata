import {
  metrics,
  type Attributes,
  type Counter,
  type Gauge,
  type Histogram,
  type MetricOptions,
  type BatchObservableResult,
  type Observable,
  type ObservableResult,
  type UpDownCounter,
} from '@opentelemetry/api';

/**
 * A counter instrument. Thin wrapper over the OTel {@link Counter}.
 * @public Named in the emitted declarations of other packages' module-scope instruments.
 */
export interface CounterInstrument {
  add(value: number, attributes?: Attributes): void;
}

/**
 * A histogram instrument. Thin wrapper over the OTel {@link Histogram}.
 * @public Named in the emitted declarations of other packages' module-scope instruments.
 */
export interface HistogramInstrument {
  record(value: number, attributes?: Attributes): void;
}

/**
 * A last-value gauge instrument.
 * @public Named in the emitted declarations of other packages' module-scope instruments.
 */
export interface GaugeInstrument {
  record(value: number, attributes?: Attributes): void;
}

/**
 * An up/down counter instrument. Thin wrapper over the OTel {@link UpDownCounter}.
 * @public Named in the emitted declarations of other packages' module-scope instruments.
 */
export interface UpDownCounterInstrument {
  add(value: number, attributes?: Attributes): void;
}

/** What an observable's callback reports: one value per attribute set, per collection. */
interface ObservableInstrument {
  observe(value: number, attributes?: Attributes): void;
}

type ObservableCallback = (observable: ObservableInstrument) => void;

/**
 * Ergonomic, runtime-agnostic façade over the OpenTelemetry metrics API.
 *
 * Instruments are created lazily on first use and memoized per
 * `(scope, kind, name)`, so:
 *
 *  - calling `getMeter(scope).histogram(name)` repeatedly is cheap and
 *    always returns a handle backed by the same underlying instrument
 *    (avoiding duplicate-registration warnings), and
 *  - defining a metric handle at module scope is safe: the underlying
 *    instrument is only created on the first `record`/`add`, which
 *    happens after the SDK's `MeterProvider` is installed.
 *
 * When no `MeterProvider` is registered, the OTel API returns no-op
 * instruments, so recording is always safe (telemetry-disabled included).
 */
interface Meter {
  gauge(name: string, options?: MetricOptions): GaugeInstrument;
  counter(name: string, options?: MetricOptions): CounterInstrument;
  histogram(name: string, options?: MetricOptions): HistogramInstrument;
  upDownCounter(name: string, options?: MetricOptions): UpDownCounterInstrument;
  /**
   * Register a callback that reports a gauge, cumulative counter, or up-down
   * counter at every collection. Unlike synchronous instruments, the observable
   * instrument is created at registration. A callback registered before the
   * SDK installs its `MeterProvider` is registered on a no-op meter and reports
   * nothing. Register callbacks after telemetry initialization, such as in a
   * server's `serve` method or a pool manager's constructor. Returns a callback
   * remover for the owning lifecycle's teardown.
   */
  observable(
    kind: ObservableKind,
    name: string,
    options: MetricOptions | undefined,
    callback: ObservableCallback,
  ): () => void;
  /**
   * Register one callback that reports several observable instruments at
   * every collection, so the callback reads its source once per collection.
   * `instruments` maps a key of the caller's choice to each instrument, and
   * the callback reports a value with `observe(key, value, attributes)`.
   * Registration follows the rules of {@link observable}. Returns a callback
   * remover.
   */
  batchObservable<Key extends string>(
    instruments: Readonly<Record<Key, ObservableSpec>>,
    callback: (observe: (key: Key, value: number, attributes?: Attributes) => void) => void,
  ): () => void;
}

/** One instrument of a {@link Meter.batchObservable} registration. */
export interface ObservableSpec {
  kind: ObservableKind;
  name: string;
  options?: MetricOptions;
}

/** The instrument an {@link Meter.observable} callback reports through. */
export type ObservableKind = 'gauge' | 'counter' | 'up_down_counter';

type AnyInstrument = Counter | Histogram | UpDownCounter | Gauge;

const instrumentCache = new Map<string, AnyInstrument>();
const observableCache = new Map<string, Observable>();
const meterCache = new Map<string, Meter>();

function memoize<T extends AnyInstrument>(key: string, create: () => T): () => T {
  return () => {
    const existing = instrumentCache.get(key);
    if (existing) {
      return existing as T;
    }
    const created = create();
    instrumentCache.set(key, created);
    return created;
  };
}

/**
 * The OTel instrument for `spec` in `scope`, created on first use. One
 * instrument per (scope, kind, name) carries every callback; two callers
 * registering the same name (e.g. `noemata.thread.cpu.time` from
 * `registerProcessMetrics` and `ThreadStatsRegistry`) would otherwise create
 * two instruments, trip the SDK's duplicate-instrument warning, and, depending
 * on the SDK's deduplication policy, lose one caller's series.
 */
function observableInstrument(scope: string, spec: ObservableSpec): Observable {
  const key = `${scope}|${spec.kind}|${spec.name}`;
  let instrument = observableCache.get(key);
  if (!instrument) {
    const otelMeter = metrics.getMeter(scope);
    instrument =
      spec.kind === 'gauge'
        ? otelMeter.createObservableGauge(spec.name, spec.options)
        : spec.kind === 'counter'
          ? otelMeter.createObservableCounter(spec.name, spec.options)
          : otelMeter.createObservableUpDownCounter(spec.name, spec.options);
    observableCache.set(key, instrument);
  }
  return instrument;
}

/**
 * Get a memoizing {@link Meter} for the given instrumentation scope.
 * Use a stable, package-qualified scope (e.g. `@noemata/clickhouse`).
 *
 * The façade itself is memoized per scope, so calling this on a hot path
 * (per query, per render) doesn't allocate.
 */
export function getMeter(scope: string): Meter {
  const cached = meterCache.get(scope);
  if (cached) {
    return cached;
  }
  const meter: Meter = {
    gauge(name, options) {
      const get = memoize(`${scope}|gauge|${name}`, () =>
        metrics.getMeter(scope).createGauge(name, options),
      );
      return { record: (value, attributes) => get().record(value, attributes) };
    },
    counter(name, options) {
      const get = memoize(`${scope}|counter|${name}`, () =>
        metrics.getMeter(scope).createCounter(name, options),
      );
      return { add: (value, attributes) => get().add(value, attributes) };
    },
    histogram(name, options) {
      const get = memoize(`${scope}|histogram|${name}`, () =>
        metrics.getMeter(scope).createHistogram(name, options),
      );
      return { record: (value, attributes) => get().record(value, attributes) };
    },
    upDownCounter(name, options) {
      const get = memoize(`${scope}|updown|${name}`, () =>
        metrics.getMeter(scope).createUpDownCounter(name, options),
      );
      return { add: (value, attributes) => get().add(value, attributes) };
    },
    observable(kind, name, options, callback) {
      const instrument = observableInstrument(scope, { kind, name, options });
      const observe = (result: ObservableResult) =>
        callback({ observe: (value, attributes) => result.observe(value, attributes) });
      instrument.addCallback(observe);
      return () => instrument.removeCallback(observe);
    },
    batchObservable(instruments, callback) {
      const entries = Object.entries(instruments) as [keyof typeof instruments, ObservableSpec][];
      const byKey = new Map(entries.map(([key, spec]) => [key, observableInstrument(scope, spec)]));
      const observables = [...byKey.values()];
      const observe = (result: BatchObservableResult) =>
        callback((key, value, attributes) => result.observe(byKey.get(key)!, value, attributes));
      const otelMeter = metrics.getMeter(scope);
      otelMeter.addBatchObservableCallback(observe, observables);
      return () => otelMeter.removeBatchObservableCallback(observe, observables);
    },
  };
  meterCache.set(scope, meter);
  return meter;
}

/**
 * Reset the instrument and meter caches. Test-only — lets a fresh
 * `MeterProvider` installed between tests back newly created instruments.
 */
export function resetMeterCache(): void {
  instrumentCache.clear();
  observableCache.clear();
  meterCache.clear();
}
