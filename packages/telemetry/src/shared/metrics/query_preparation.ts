import { activeComponent } from '../tracing/component_context.ts';
import {
  ATTR_NOEMATA_COMPONENT,
  ATTR_NOEMATA_QUERY_CACHE,
  ATTR_NOEMATA_QUERY_OUTCOME,
  ATTR_NOEMATA_SQL_POSITION,
  ATTR_NOEMATA_TEMPLATE_OPERATION,
} from '../semconv.ts';
import { getMeter } from './get_meter.ts';
import {
  METER_SCOPE_FRAMES,
  METRIC_QUERY_CACHE_LOOKUPS,
  METRIC_QUERY_CACHE_ENTRIES,
  METRIC_QUERY_CACHE_KEY_CHARACTERS,
  METRIC_QUERY_CACHE_INSTANCES,
  METRIC_QUERY_SQL_PARSES,
  METRIC_QUERY_TEMPLATE_OPERATIONS,
} from './metric_names.ts';

/** Bounded cache categories; SQL text and source identities must never become attributes. */
export type QueryCacheName = 'expression' | 'statement' | 'syntax' | 'node';
type CacheOutcome = 'hit' | 'miss' | 'invalidated' | 'bypass';
interface Cache {
  readonly size: number;
  readonly keyCharacters: number;
}
interface CacheRegistration {
  name: QueryCacheName;
  cache: WeakRef<Cache>;
}
const caches = new Set<CacheRegistration>();
const registered = new WeakSet<Cache>();
const collected = new FinalizationRegistry<CacheRegistration>((registration) =>
  caches.delete(registration),
);
const names: readonly QueryCacheName[] = ['expression', 'statement', 'syntax', 'node'];
const meter = getMeter(METER_SCOPE_FRAMES);
const lookups = meter.counter(METRIC_QUERY_CACHE_LOOKUPS, {
  unit: '{lookup}',
  description:
    'Query preparation cache lookups by outcome; invalidated entries require compilation',
});
const parses = meter.counter(METRIC_QUERY_SQL_PARSES, {
  unit: '{parse}',
  description: 'Actual SQL parser attempts, including failed and repeated parses',
});
const templates = meter.counter(METRIC_QUERY_TEMPLATE_OPERATIONS, {
  unit: '{operation}',
  description: 'Query template construction, binding and expansion operations',
});
let providers = 0;

/** Observes retained entries without extending the lifetime of their owning cache. */
export function observeQueryCache(name: QueryCacheName, cache: Cache): void {
  if (registered.has(cache)) {
    return;
  }
  registered.add(cache);
  const registration = { name, cache: new WeakRef(cache) };
  caches.add(registration);
  collected.register(cache, registration);
}

/** Registers observables after the SDK is installed and removes them on provider shutdown. */
export function enableQueryPreparationMetrics(): () => void {
  providers++;
  let stopped = false;
  const stops = [
    { name: METRIC_QUERY_CACHE_ENTRIES, unit: '{entry}', field: 'entries' },
    { name: METRIC_QUERY_CACHE_KEY_CHARACTERS, unit: '{character}', field: 'characters' },
    { name: METRIC_QUERY_CACHE_INSTANCES, unit: '{cache}', field: 'instances' },
  ].map(({ name, unit, field }) =>
    meter.observable(
      'gauge',
      name,
      {
        unit,
        description:
          'Live query preparation caches; string key lengths count UTF-16 code units, not heap bytes',
      },
      (result) => {
        const totals = new Map(names.map((name) => [name, 0]));
        for (const registration of caches) {
          const cache = registration.cache.deref();
          if (cache === undefined) {
            caches.delete(registration);
            continue;
          }
          const count =
            field === 'instances' ? 1 : field === 'characters' ? cache.keyCharacters : cache.size;
          totals.set(registration.name, totals.get(registration.name)! + count);
        }
        for (const [name, count] of totals) {
          result.observe(count, { [ATTR_NOEMATA_QUERY_CACHE]: name });
        }
      },
    ),
  );
  return () => {
    if (stopped) {
      return;
    }
    stopped = true;
    providers--;
    for (const stop of stops) {
      stop();
    }
  };
}

export function recordQueryCacheLookup(cache: QueryCacheName, outcome: CacheOutcome): void {
  if (providers === 0) {
    return;
  }
  lookups.add(1, {
    [ATTR_NOEMATA_QUERY_CACHE]: cache,
    [ATTR_NOEMATA_QUERY_OUTCOME]: outcome,
    ...component(),
  });
}
export function recordQueryParse(
  position:
    | 'statement'
    | 'expression'
    | 'relation'
    | 'from_clause'
    | 'sort_item'
    | 'grouping_element'
    | 'name',
  outcome: 'ok' | 'error',
): void {
  if (providers === 0) {
    return;
  }
  parses.add(1, {
    [ATTR_NOEMATA_SQL_POSITION]: position,
    [ATTR_NOEMATA_QUERY_OUTCOME]: outcome,
    ...component(),
  });
}
export function recordQueryTemplate(
  operation: 'definition' | 'instance' | 'bind' | 'compose',
): void {
  if (providers === 0) {
    return;
  }
  templates.add(1, { [ATTR_NOEMATA_TEMPLATE_OPERATION]: operation, ...component() });
}
function component() {
  const value = activeComponent();
  return value === undefined ? {} : { [ATTR_NOEMATA_COMPONENT]: value };
}
