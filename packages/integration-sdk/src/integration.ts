import type { ContributeContext, IntegrationContext } from './context.ts';
import type { Contribution } from './contribution.ts';

/**
 * What `probe()` found on this host. `meta` carries the facts `contribute()`
 * needs, such as a binary path or a config file location.
 */
export interface ProbeResult<TMeta = unknown> {
  /** Whether the observed software was found. */
  available: boolean;
  /** One line shown next to the result: the version found, or why detection failed. */
  detail?: string;
  /** Names for what the integration can collect on this host, e.g. `native-otel`. */
  capabilities?: string[];
  meta?: TMeta;
}

/**
 * The entry module's default export. `probe()` reports host availability;
 * `contribute()` returns the integration's contribution for that host.
 */
export interface IntegrationDefinition<TMeta = unknown, TSettings = unknown> {
  /**
   * Report whether the observed software is present. Runs whenever the CLI
   * writes the collector configuration and on every integration install, so it must not prompt, write files, or take more than a few seconds.
   */
  probe?(ctx: IntegrationContext): Promise<ProbeResult<TMeta>>;
  /**
   * Return the integration's contribution. This runs when
   * `probe.available` is false as well.
   */
  contribute?(
    probe: ProbeResult<TMeta>,
    ctx: ContributeContext<TSettings>,
  ): Contribution | Promise<Contribution>;
}

/**
 * Infer `TMeta` from `probe()` and `TSettings` from `contribute()`'s context.
 */
export function defineIntegration<TMeta = unknown, TSettings = unknown>(
  definition: IntegrationDefinition<TMeta, TSettings>,
): IntegrationDefinition<TMeta, TSettings> {
  return definition;
}
