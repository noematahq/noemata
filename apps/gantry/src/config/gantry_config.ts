import { ts } from '@noemata/tinyschema';

/**
 * The observability products gantry can stand up and benchmark.
 *
 * A union of one today. Adding a product means extending this union, adding its
 * lifecycle to the `PRODUCTS` registry, and a key on the per-product config
 * records — the compiler enumerates each site.
 */
export type GantryProduct = 'noemata';

const gantryProductSchema = ts.exact<GantryProduct>()(
  ts.def('GantryProduct', ts.string(['noemata'])),
);

export type ClickHouseAuthenticationKind = 'none' | 'password';

const clickHouseAuthenticationKindSchema = ts.exact<ClickHouseAuthenticationKind>()(
  ts.def('GantryClickHouseAuthenticationKind', ts.string(['none', 'password'])),
);

/**
 * Point gantry at an existing ClickHouse that already holds OTel data. `hosts`
 * is the HTTP endpoint (e.g. `http://localhost:8123`); the bench harness also
 * opens this for cache clears and `system.query_log` correlation. The password,
 * when `authentication: 'password'`, comes from the environment
 * (`NOEMATA_CH_PASSWORD`), never the config file.
 */
interface GantryClickHouseExternal {
  external: {
    hosts: string;
    native_port?: number;
    authentication?: ClickHouseAuthenticationKind;
    database: string;
  };
}

const gantryClickHouseExternalSchema = ts.exact<GantryClickHouseExternal>()(
  ts.def(
    'GantryClickHouseExternal',
    ts.robject({
      external: ts.object(
        {
          hosts: ts.string(),
          native_port: ts.number(),
          authentication: clickHouseAuthenticationKindSchema,
          database: ts.string(),
        },
        { required: ['hosts', 'database'] },
      ),
    }),
  ),
);

/**
 * Where the products read data from. An external-variant union of one: gantry
 * never provisions ClickHouse, so a seeded/bundled variant would be a second
 * member here.
 */
export type GantryClickHouseConfig = GantryClickHouseExternal;

const gantryClickHouseConfigSchema = ts.exact<GantryClickHouseConfig>()(
  gantryClickHouseExternalSchema,
);

/**
 * A frozen, byte-identical benchmark window. Explicit epoch-ms bounds (not a
 * relative `now-Xh`, which would drift between loads). Bucket granularity is
 * deliberately *not* pinned here: each product's dashboard buckets the way its
 * users would, so each is measured as authored.
 */
export interface GantryRange {
  label: string;
  from_ms: number;
  to_ms: number;
}

const gantryRangeSchema = ts.exact<GantryRange>()(
  ts.def(
    'GantryRange',
    ts.robject({
      label: ts.string(),
      from_ms: ts.number(),
      to_ms: ts.number(),
    }),
  ),
);

/**
 * Which ClickHouse caches to drop before each run.
 * - `all`: query + mark + uncompressed + compiled-expression — a true cold run,
 *   but the mark/uncompressed drops affect every tenant, so only safe on a
 *   dedicated/writable CH.
 * - `query`: only the query-result cache — benign enough to run against a
 *   shared CH (the data-path caches stay warm, so it is NOT disk-cold).
 */
export type CacheClearScope = 'all' | 'query';

export interface GantryBenchOptions {
  runs?: number;
  warmups?: number;
  /** Drop ClickHouse caches before each run (needs the privilege to `SYSTEM DROP … CACHE`). */
  clear_cache?: boolean;
  /** Which caches `clear_cache` drops (default `all`). Use `query` against a shared CH. */
  clear_cache_scope?: CacheClearScope;
  /** Collect per-run ClickHouse server cost from system.query_log (writes via SYSTEM FLUSH LOGS). */
  collect_ch_cost?: boolean;
  /**
   * CPU slowdown multiplier for the Lighthouse audit. Defaults to 4× (the
   * dashboards are client-CPU-bound, so the throttle keeps the comparison
   * sensitive to per-product JS cost); set to 1 to model a fast machine.
   */
  cpu_slowdown_multiplier?: number;
}

const gantryBenchOptionsSchema = ts.exact<GantryBenchOptions>()(
  ts.def(
    'GantryBenchOptions',
    ts.object({
      runs: ts.number(),
      warmups: ts.number(),
      clear_cache: ts.boolean(),
      clear_cache_scope: ts.string(['all', 'query']),
      collect_ch_cost: ts.boolean(),
      cpu_slowdown_multiplier: ts.number(),
    }),
  ),
);

/**
 * Per-product port overrides; unset products are auto-assigned at `up`.
 *
 * Keyed by {@link GantryProduct}, so adding a product to that union adds the key
 * here too — `ts.exact` checks the schema structurally against this type, so a
 * missing member fails the build instead of silently accepting no override.
 */
type GantryPorts = Partial<Record<GantryProduct, number>>;

const gantryPortsSchema = ts.exact<GantryPorts>()(
  ts.def('GantryPorts', ts.object({ noemata: ts.number() })),
);

/**
 * Per-product origin the bench loads targets from (e.g. `https://localhost:3000`).
 * Written by `up`, or set by hand to bench a product started elsewhere. Each
 * product is reached at its own origin.
 */
export type GantryOrigins = Partial<Record<GantryProduct, string>>;

const gantryOriginsSchema = ts.exact<GantryOrigins>()(
  ts.def('GantryOrigins', ts.object({ noemata: ts.string() })),
);

/**
 * The gantry config. `clickhouse` is an external-variant union; what to measure
 * lives in the scenario registry, which `scenarios` only selects from.
 */
export interface GantryConfig {
  $schema?: string;
  products: GantryProduct[];
  clickhouse: GantryClickHouseConfig;
  ranges: GantryRange[];
  /** Scenario ids to run; every scenario in the registry when unset. */
  scenarios?: string[];
  bench?: GantryBenchOptions;
  ports?: GantryPorts;
  origins?: GantryOrigins;
}

export const gantryConfigSchema = ts.exact<GantryConfig>()(
  ts.def(
    'GantryConfig',
    ts.object(
      {
        $schema: ts.string(),
        products: ts.array(gantryProductSchema),
        clickhouse: gantryClickHouseConfigSchema,
        ranges: ts.array(gantryRangeSchema),
        scenarios: ts.array(ts.string()),
        bench: gantryBenchOptionsSchema,
        ports: gantryPortsSchema,
        origins: gantryOriginsSchema,
      },
      { required: ['products', 'clickhouse', 'ranges'], additionalProperties: false },
    ),
  ),
);
/**
 * The bench defaults, applied once by `loadGantryConfig`. Consumers read the
 * resolved {@link ResolvedGantryConfig}, so this is the only place a default
 * lives — a second `??` downstream would be silently dead.
 *
 * The 4× CPU throttle is deliberate: these dashboards are client-CPU-bound, so
 * it keeps the comparison sensitive to per-product JS cost. Set 1 to model a
 * fast machine.
 */
export const DEFAULT_BENCH_OPTIONS: Required<GantryBenchOptions> = {
  runs: 8,
  warmups: 2,
  clear_cache: true,
  clear_cache_scope: 'all',
  collect_ch_cost: true,
  cpu_slowdown_multiplier: 4,
};

/** A config with every optional bench knob resolved to a concrete value. */
export type ResolvedGantryConfig = Omit<GantryConfig, 'bench'> & {
  bench: Required<GantryBenchOptions>;
};
