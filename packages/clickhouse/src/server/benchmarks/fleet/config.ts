import type { SoakConfig } from '../soak/config.ts';

/** The workflow kinds the fleet generator writes. `threshold` groups its readings; `appears` keeps a seen set. */
export const FLEET_KINDS = [
  'threshold',
  'threshold_ungrouped',
  'changes',
  'appears',
  'burn_rate',
] as const;

export type FleetKind = (typeof FLEET_KINDS)[number];

/** The relative weight of each kind in the generated fleet. */
export type FleetMix = Record<FleetKind, number>;

export const DEFAULT_MIX: FleetMix = {
  threshold: 5,
  threshold_ungrouped: 2,
  changes: 1,
  appears: 1,
  burn_rate: 1,
};

/** The recording's parameters, stored as `config.json` in the recording directory. */
export interface FleetConfig {
  /** The largest workflow count the recording serves. */
  workflows: number;
  /** Occurrences of every workflow; the first plans against empty state, later ones read carried state. */
  occurrences: number;
  /** Host frames, each a copy of the `@opentelemetry` root frame with its own view node. */
  frames: number;
  /** Workflows files in each frame. */
  files_per_frame: number;
  mix: FleetMix;
  /** Seeds the definition generator. */
  seed: number;
  /** Services in the synthetic trace data. */
  services: number;
  /**
   * The distinct groupings that grouped threshold workflows draw from: the
   * first entries of `THRESHOLD_GROUPINGS` in `definitions.ts`.
   */
  groupings: number;
}

export const DEFAULT_CONFIG: FleetConfig = {
  workflows: 6000,
  occurrences: 3,
  frames: 8,
  files_per_frame: 4,
  mix: DEFAULT_MIX,
  seed: 1,
  services: 16,
  groupings: 5,
};

/**
 * The configuration in the `config.json` text `text`. A recording made
 * before `groupings` existed used the default five groupings.
 */
export function parseFleetConfig(text: string): FleetConfig {
  const config = JSON.parse(text) as Omit<FleetConfig, 'groupings'> & { groupings?: number };
  return { ...config, groupings: config.groupings ?? DEFAULT_CONFIG.groupings };
}

/** The soak configuration whose seed data, rollup bounds, and occurrence windows the fleet reuses. */
export function soakConfig(config: FleetConfig): SoakConfig {
  return { ticks: config.occurrences, services: config.services, concurrency: 1 };
}

/** Parses `--workflows=100,1000,6000` into distinct ascending counts. */
export function parseWorkflowCounts(text: string): number[] {
  const counts = text.split(',').map((part) => {
    const count = Number(part.trim());
    if (!Number.isInteger(count) || count < 1) {
      throw new Error(`Invalid workflow count "${part}"; expected a positive integer`);
    }
    return count;
  });
  return [...new Set(counts)].sort((a, b) => a - b);
}

/**
 * Parses `--mix=threshold:5,changes:1` into weights for every kind. Kinds
 * missing from the text get weight 0; at least one weight must be positive.
 */
export function parseMix(text: string): FleetMix {
  const mix: FleetMix = {
    threshold: 0,
    threshold_ungrouped: 0,
    changes: 0,
    appears: 0,
    burn_rate: 0,
  };
  const seen = new Set<string>();
  for (const part of text.split(',')) {
    const [name, weight, ...rest] = part.trim().split(':');
    const kind = FLEET_KINDS.find((kind) => kind === name);
    if (kind === undefined) {
      throw new Error(`Unknown workflow kind "${name}"; expected one of ${FLEET_KINDS.join(', ')}`);
    }
    if (seen.has(kind)) {
      throw new Error(`Workflow kind "${kind}" appears twice in the mix`);
    }
    seen.add(kind);
    const value = Number(weight);
    if (rest.length > 0 || weight === undefined || !Number.isFinite(value) || value < 0) {
      throw new Error(`Invalid weight in "${part}"; expected <kind>:<non-negative number>`);
    }
    mix[kind] = value;
  }
  if (Object.values(mix).every((value) => value === 0)) {
    throw new Error('The mix needs at least one positive weight');
  }
  return mix;
}

/** Formats a mix in the `--mix` syntax, omitting kinds with weight 0. */
export function formatMix(mix: FleetMix): string {
  return FLEET_KINDS.filter((kind) => mix[kind] > 0)
    .map((kind) => `${kind}:${mix[kind]}`)
    .join(',');
}

/** Parses a positive integer option, naming the option in the error. */
export function positiveInteger(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--${name} must be a positive integer, got "${text}"`);
  }
  return value;
}
