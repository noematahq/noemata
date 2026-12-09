import type { NodeLookupOutcome, NodeLookupSource } from '@noemata/sql/node_accounting.ts';
import { sumEngineCounts } from '@noemata/sql/engine/engine_accounting.ts';
import { formatEngineCounts } from '../engine_report.ts';
import type {
  BracketCounts,
  CacheCount,
  OwnerAccountingReport,
  OwnerPhase,
  SiteCount,
} from './owner_accounting.ts';
import { markdownTable } from './result.ts';

/** The owner counts the worker writes for one workflow count with `FLEET_OWNER_COUNTS`. */
export interface FleetOwnerCounts extends OwnerAccountingReport {
  workflows: number;
  /** Distinct view instances the workflows run on. */
  hostFrames: number;
}

/** The bytes of one entry of a list of nodes, and of one more field of a node, on a 64-bit V8 heap without pointer compression. */
const POINTER_BYTES = 8;

/** The classes the per-class tables list; the rest are summed. */
const LISTED_CLASSES = 12;

/** The call sites the site table lists; the rest are summed. */
const LISTED_SITES = 20;

const LOOKUPS: readonly (readonly [NodeLookupSource, NodeLookupOutcome])[] = [
  ['intern', 'hit'],
  ['intern', 'miss'],
  ['intern', 'bypass'],
  ['text', 'hit'],
  ['text', 'miss'],
  ['syntax', 'hit'],
  ['syntax', 'miss'],
  ['probe', 'hit'],
  ['probe', 'miss'],
  ['probe', 'bypass'],
];

const fixed = (value: number, digits = 1) => value.toFixed(digits);
const percent = (part: number, whole: number) =>
  whole === 0 ? '0.0' : ((100 * part) / whole).toFixed(1);

/** The phase `name` of `result`. */
function phase(result: FleetOwnerCounts, name: string): OwnerPhase {
  const found = result.phases.find((entry) => entry.name === name);
  if (found === undefined) {
    throw new Error(`The owner counts of ${result.workflows} workflows have no phase ${name}`);
  }
  return found;
}

/** The occurrence phases of `result`, in order. */
function occurrences(result: FleetOwnerCounts): OwnerPhase[] {
  return result.phases.filter((entry) => entry.name.startsWith('occurrence '));
}

/** The phases before the first occurrence: the store, the files, the views, and the compiler modules. */
function preparation(result: FleetOwnerCounts): OwnerPhase[] {
  return result.phases.filter((entry) => !entry.name.startsWith('occurrence '));
}

const entries = (caches: readonly CacheCount[]) =>
  caches.reduce((sum, cache) => sum + cache.entries, 0);

/** The per-workflow change of `pick` between each pair of consecutive counts. */
function slopes(
  sorted: readonly FleetOwnerCounts[],
  pick: (result: FleetOwnerCounts) => number,
): string[] {
  return sorted
    .slice(1)
    .map((result, index) =>
      fixed((pick(result) - pick(sorted[index]!)) / (result.workflows - sorted[index]!.workflows)),
    );
}

const slopeHeader = (sorted: readonly FleetOwnerCounts[]) =>
  sorted
    .slice(1)
    .map((result, index) => `${sorted[index]!.workflows} → ${result.workflows} per wf`);

/** The entries of every node cache after the preparation, the first occurrence, and the last one. */
function cacheTotals(sorted: readonly FleetOwnerCounts[]): string {
  return markdownTable(
    [
      'workflows',
      'entries before the runs',
      'after occurrence 1',
      'after the last occurrence',
      'module constants',
      'evicted',
      'largest cache',
    ],
    sorted.map((result) => {
      const last = occurrences(result).at(-1)!;
      const largest = last.caches[0];
      return [
        String(result.workflows),
        String(entries(preparation(result).at(-1)!.caches)),
        String(entries(phase(result, 'occurrence 1').caches)),
        String(entries(last.caches)),
        String(last.caches.reduce((sum, cache) => sum + cache.preexisting, 0)),
        String(last.caches.reduce((sum, cache) => sum + cache.evicted, 0)),
        largest === undefined ? '' : `${largest.label} ${largest.entries}`,
      ];
    }),
  );
}

/** The entries of the largest caches after the last occurrence, with the slope per workflow. */
function cachesByClass(sorted: readonly FleetOwnerCounts[]): string {
  const finalCaches = (result: FleetOwnerCounts) => occurrences(result).at(-1)!.caches;
  const labels = finalCaches(sorted.at(-1)!)
    .slice(0, LISTED_CLASSES)
    .map((cache) => cache.label);
  const of = (result: FleetOwnerCounts, label: string) =>
    finalCaches(result).find((cache) => cache.label === label);
  const rest = (result: FleetOwnerCounts, pick: (cache: CacheCount) => number) =>
    finalCaches(result)
      .filter((cache) => !labels.includes(cache.label))
      .reduce((sum, cache) => sum + pick(cache), 0);
  const row = (
    label: string,
    pick: (result: FleetOwnerCounts, read: (cache: CacheCount) => number) => number,
  ) => [
    label,
    ...sorted.map((result) => String(pick(result, (cache) => cache.entries))),
    ...slopes(sorted, (result) => pick(result, (cache) => cache.entries)),
    String(pick(sorted.at(-1)!, (cache) => cache.evicted)),
  ];
  return markdownTable(
    [
      'cache',
      ...sorted.map((result) => `${result.workflows} wf`),
      ...slopeHeader(sorted),
      'evicted',
    ],
    [
      ...labels.map((label) =>
        row(label, (result, read) => {
          const cache = of(result, label);
          return cache === undefined ? 0 : read(cache);
        }),
      ),
      row('other caches', rest),
      row('all caches', (result, read) =>
        finalCaches(result).reduce((sum, cache) => sum + read(cache), 0),
      ),
    ],
  );
}

/** The lookups of each phase by source and outcome: totals before the runs, per workflow in an occurrence. */
function lookups(result: FleetOwnerCounts): string {
  const count = (phases: readonly OwnerPhase[], source: string, outcome: string) =>
    phases.reduce(
      (sum, entry) =>
        sum +
        (entry.lookups.find((lookup) => lookup.source === source && lookup.outcome === outcome)
          ?.lookups ?? 0),
      0,
    );
  return markdownTable(
    ['phase', ...LOOKUPS.map(([source, outcome]) => `${source} ${outcome}`)],
    [
      [
        'before the runs, total',
        ...LOOKUPS.map(([source, outcome]) => String(count(preparation(result), source, outcome))),
      ],
      ...occurrences(result).map((entry) => [
        `${entry.name}, per wf`,
        ...LOOKUPS.map(([source, outcome]) =>
          fixed(count([entry], source, outcome) / result.workflows),
        ),
      ]),
    ],
  );
}

/** The acquisitions inside the workflow brackets of each occurrence, per workflow. */
function brackets(sorted: readonly FleetOwnerCounts[]): string {
  return markdownTable(
    [
      'workflows',
      'occurrence',
      'acquisitions/wf',
      'distinct nodes/wf',
      'roots/wf',
      'probe hits/wf',
      'most acquisitions of one wf',
    ],
    sorted.flatMap((result) =>
      occurrences(result).map((entry, index) => {
        const counts = entry.brackets;
        const per = (pick: (counts: BracketCounts) => number) =>
          counts === null ? '' : fixed(pick(counts) / result.workflows);
        return [
          String(result.workflows),
          String(index + 1),
          per((value) => value.acquisitions),
          per((value) => value.distinct),
          per((value) => value.roots),
          per((value) => value.probeHits),
          counts === null ? '' : String(counts.maxAcquisitions),
        ];
      }),
    ),
  );
}

/** The interned nodes by the number of workflows whose runs acquired them. */
function distribution(sorted: readonly FleetOwnerCounts[]): string {
  const rows = sorted.flatMap((result) => {
    const [all, ...classes] = result.classes;
    const listed = result === sorted.at(-1) ? [all!, ...classes.slice(0, LISTED_CLASSES)] : [all!];
    return listed.map((entry) => {
      const { none, one, few, many, all: every } = entry.workflows;
      const owned = entry.nodes - none;
      return [
        String(result.workflows),
        entry.label,
        String(entry.nodes),
        percent(none, entry.nodes),
        percent(one, entry.nodes),
        percent(few, entry.nodes),
        percent(many, entry.nodes),
        percent(every, entry.nodes),
        owned === 0 ? '' : fixed(entry.pairs.workflow / owned),
        fixed(entry.pairs.workflow / result.workflows),
      ];
    });
  });
  return markdownTable(
    [
      'workflows',
      'class',
      'nodes',
      'no wf %',
      '1 wf %',
      '2 to 10 wf %',
      'more than 10 wf %',
      'all wf %',
      'mean wf per acquired node',
      'node and wf pairs per wf',
    ],
    rows,
  );
}

/**
 * The bytes per workflow of an owner count on each interned node and a list
 * of acquired nodes on each owner. What a workflow keeps is its first
 * occurrence minus a later one: a later occurrence repeats the acquisitions
 * that every run makes.
 */
function bounds(sorted: readonly FleetOwnerCounts[]): string {
  const finalEntries = (result: FleetOwnerCounts) => entries(occurrences(result).at(-1)!.caches);
  const nodeSlopes = ['', ...slopes(sorted, finalEntries)];
  return markdownTable(
    [
      'workflows',
      'kept roots/wf',
      'kept distinct nodes/wf',
      'kept acquisitions/wf',
      'acquisitions per later run/wf',
      'new interned nodes per wf',
      'lower bound B/wf',
      'list of distinct nodes B/wf',
      'upper bound B/wf',
      'upper bound growth per later run B/wf',
    ],
    sorted.map((result, index) => {
      const [first, ...later] = occurrences(result).map((entry) => entry.brackets);
      const steady = later.at(-1) ?? null;
      const kept = (pick: (counts: BracketCounts) => number) =>
        first == null ? 0 : (pick(first) - (steady === null ? 0 : pick(steady))) / result.workflows;
      const perRun = steady === null ? 0 : steady.acquisitions / result.workflows;
      const newNodes = nodeSlopes[index]!;
      return [
        String(result.workflows),
        fixed(kept((counts) => counts.roots)),
        fixed(kept((counts) => counts.distinct)),
        fixed(kept((counts) => counts.acquisitions)),
        fixed(perRun),
        newNodes,
        fixed(POINTER_BYTES * kept((counts) => counts.roots), 0),
        fixed(POINTER_BYTES * kept((counts) => counts.distinct), 0),
        newNodes === ''
          ? ''
          : fixed(POINTER_BYTES * (kept((counts) => counts.acquisitions) + Number(newNodes)), 0),
        fixed(POINTER_BYTES * perRun, 0),
      ];
    }),
  );
}

/** The statement compiles of each occurrence and the prepared statements kept of them. */
function statements(sorted: readonly FleetOwnerCounts[]): string {
  return markdownTable(
    [
      'workflows',
      'occurrence',
      'invocation compiles',
      'of instance statements',
      'of new statement nodes',
      'replayed',
      'compiled',
      'kept',
      'kept on new statement nodes',
      'replaced another view instance',
      'dropped of the same instance',
      'replayed %',
      'kept/wf',
    ],
    sorted.flatMap((result) =>
      occurrences(result).map(({ statements: counts }, index) => [
        String(result.workflows),
        String(index + 1),
        String(counts.invocations),
        String(counts.instanceStatements),
        String(counts.newNodes),
        String(counts.replayed),
        String(counts.compiled),
        String(counts.kept),
        String(counts.keptOnNewNodes),
        String(counts.replacedInstance),
        String(counts.droppedSameInstance),
        percent(counts.replayed, counts.invocations),
        fixed(counts.kept / result.workflows, 2),
      ]),
    ),
  );
}

/** The host frames and statement nodes of each count. */
function statementNodes(sorted: readonly FleetOwnerCounts[]): string {
  return markdownTable(
    [
      'workflows',
      'host frames',
      'workflows files',
      'distinct statement nodes',
      'invocations among them',
      'invocations whose instance statement kept compiles of 1 view instance',
      'of more than 1',
    ],
    sorted.map((result) => [
      String(result.workflows),
      String(result.hostFrames),
      String(result.owners.file),
      String(result.statementNodes.all),
      String(result.statementNodes.invocations),
      String(result.invocationsByViewInstances.one),
      String(result.invocationsByViewInstances.more),
    ]),
  );
}

/** The acquisitions of `sites` summed by `key`, most first. */
function sumSites(sites: readonly SiteCount[], key: (site: string) => string): Map<string, number> {
  const sums = new Map<string, number>();
  for (const { site, acquisitions } of sites) {
    sums.set(key(site), (sums.get(key(site)) ?? 0) + acquisitions);
  }
  return new Map([...sums].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

/**
 * The acquisitions per workflow of the first and the last occurrence by the
 * directory of their call site. The difference is what a workflow keeps.
 */
function siteDirectories(result: FleetOwnerCounts): string {
  const directory = (site: string) => site.slice(0, site.lastIndexOf('/') + 1);
  const all = occurrences(result);
  const first = sumSites(all[0]!.sites, directory);
  const last = sumSites(all.at(-1)!.sites, directory);
  const per = (acquisitions: number) => fixed(acquisitions / result.workflows);
  const sum = (sites: Map<string, number>) =>
    [...sites.values()].reduce((total, acquisitions) => total + acquisitions, 0);
  return markdownTable(
    ['directory of the call site', 'first occurrence/wf', 'last occurrence/wf', 'kept/wf'],
    [
      ...[...first].map(([name, acquisitions]) => [
        name,
        per(acquisitions),
        per(last.get(name) ?? 0),
        per(acquisitions - (last.get(name) ?? 0)),
      ]),
      ['all directories', per(sum(first)), per(sum(last)), per(sum(first) - sum(last))],
    ],
  );
}

/** The call sites with the most acquisitions in the last occurrence, per workflow. */
function sites(result: FleetOwnerCounts): string {
  const sampled = occurrences(result).at(-1)!.sites;
  const total = sampled.reduce((sum, site) => sum + site.acquisitions, 0);
  const listed = sampled.slice(0, LISTED_SITES);
  const rest = total - listed.reduce((sum, site) => sum + site.acquisitions, 0);
  return markdownTable(
    ['call site', 'acquisitions/wf'],
    [
      ...listed.map(({ site, acquisitions }) => [site, fixed(acquisitions / result.workflows)]),
      [`${sampled.length - listed.length} other sites`, fixed(rest / result.workflows)],
      ['all sites', fixed(total / result.workflows)],
    ],
  );
}

/**
 * The in-memory statement work of each count: the first occurrence and the
 * later occurrences, per workflow.
 */
function engine(sorted: readonly FleetOwnerCounts[]): string {
  return formatEngineCounts(
    sorted.flatMap((result) => {
      const [first, ...later] = occurrences(result);
      return [
        {
          label: `${result.workflows} wf, occurrence 1, per wf`,
          counts: first!.engine,
          per: result.workflows,
        },
        ...(later.length === 0
          ? []
          : [
              {
                label: `${result.workflows} wf, occurrences 2–${later.length + 1}, per wf and occurrence`,
                counts: sumEngineCounts(later.map((entry) => entry.engine)),
                per: result.workflows * later.length,
              },
            ]),
      ];
    }),
  );
}

/** Markdown tables of the owner counts of each workflow count. */
export function formatOwnerCounts(results: readonly FleetOwnerCounts[]): string {
  const sorted = [...results].sort((a, b) => a.workflows - b.workflows);
  return [
    '## Node cache entries',
    cacheTotals(sorted),
    '### Entries after the last occurrence by cache',
    cachesByClass(sorted),
    '## Lookups by source and outcome',
    ...sorted.flatMap((result) => [`### ${result.workflows} workflows`, lookups(result)]),
    '## Acquisitions inside workflow runs',
    brackets(sorted),
    '## Workflows per interned node',
    distribution(sorted),
    `### Acquisitions by the directory of their call site, ${sorted.at(-1)!.workflows} workflows`,
    siteDirectories(sorted.at(-1)!),
    `### Call sites of the acquisitions in the last occurrence, ${sorted.at(-1)!.workflows} workflows`,
    sites(sorted.at(-1)!),
    '## Bytes per workflow of owner counts and owner lists',
    bounds(sorted),
    '## Statement compiles',
    statements(sorted),
    statementNodes(sorted),
    '## In-memory statements',
    engine(sorted),
  ].join('\n\n');
}
