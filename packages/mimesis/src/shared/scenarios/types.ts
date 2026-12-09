import type { Mimesis } from '../mimesis.ts';
import type { Rand } from '../rand/rand.ts';
import type { DurationInput } from '../schedule/duration.ts';
import type { TickStream } from '../schedule/tick_stream.ts';
import type { TimeInput } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

/**
 * Either a fixed time window (historical backfill) or wall-clock-paced
 * live emission until aborted.
 */
export type ScenarioMode = { from: TimeInput; to: TimeInput } | { live: true };

export interface ScenarioContext {
  /**
   * Build a TickStream at the given cadence. The same scenario code
   * works in live and historical modes — only the resolved stream
   * differs (bounded vs unbounded).
   */
  every(interval: DurationInput): TickStream;
  /** Mimesis instance for building resource/scope/span/log/metric trees. */
  mimesis: Mimesis;
  /** Same RNG as `mimesis.rand`; shared with builders. */
  rand: Rand;
  /** Optional cancellation, propagated into live streams. */
  signal?: AbortSignal;
}

/**
 * A scenario is a pure function: given a context, yield envelopes. The
 * function returns an `AsyncIterable<Envelope>` that the runner pipes
 * into a writer.
 */
export type Scenario = (ctx: ScenarioContext) => AsyncIterable<Envelope>;

/** Optional registry shape so user code can list/dispatch built-ins. */
export interface ScenarioDefinition {
  name: string;
  description: string;
  run: Scenario;
}
