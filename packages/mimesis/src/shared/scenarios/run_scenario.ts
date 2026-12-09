import { mimesis } from '../mimesis.ts';
import { live } from '../schedule/live.ts';
import { timerange } from '../schedule/timerange.ts';
import type { Envelope } from '../writer/envelope.ts';
import type { Scenario, ScenarioContext, ScenarioMode } from './types.ts';

interface ScenarioRunOptions {
  mode: ScenarioMode;
  /** Seed for both RNG and ID generation. Default `0`. */
  seed?: number | string;
  /** Aborts live mode and short-circuits historical iteration. */
  signal?: AbortSignal;
}

/** Runs a scenario and returns its envelope stream. */
export function runScenario(
  scenario: Scenario,
  options: ScenarioRunOptions,
): AsyncIterable<Envelope> {
  const m = mimesis({ seed: options.seed ?? 0 });
  const ctx: ScenarioContext = {
    mimesis: m,
    rand: m.rand,
    signal: options.signal,
    every(interval) {
      if ('live' in options.mode) {
        return live({ tickEvery: interval, signal: options.signal });
      }
      return timerange(options.mode.from, options.mode.to).interval(interval);
    },
  };
  return scenario(ctx);
}
