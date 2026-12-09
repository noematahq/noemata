import type { SQLWorkerArenaStats } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import type { ArenaPublicationsStats } from '@noemata/table/arena_publications.ts';
import type { SharedArenaStats } from '@noemata/table/shared_arena.ts';
import type { Allocation } from './allocation.ts';
import type { Census, CensusClass } from './census.ts';
import type { FragmentProgramCounts, ProcessMemory, ThreadMemory } from './memory_probe.ts';
import {
  STATEMENT_FAMILIES,
  type StatementFamily,
  type StatementFamilyCounts,
} from './statement_families.ts';

/** The `process.memoryUsage()` fields the benchmark reports, in bytes. */
export interface FleetMemory {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  /** The buffers of the kept AST regions of the process (`astRegionBytes(true)`), which the shared-memory budget covers. */
  keptRegions: number;
}

/** One occurrence of every workflow, and the memory after forced collection. */
export interface TickResult {
  wallMs: number;
  mainThreadCpuMs: number;
  /** CPU time of every thread of the process, SQL workers included. */
  processCpuMs: number;
  /** The forced collections after the occurrence. */
  collectMs: number;
  /** Main-thread allocation and collections during the occurrence, without the forced collections after it. */
  allocation: Allocation;
  /** The part of `allocation.bytes` inside workflow runs: runtime creation, the occurrence, and disposal. */
  runAllocatedBytes: number;
  /** Execution slices, including identity initialization continuations. */
  slices: number;
  memory: FleetMemory;
  /** The nodes and syntaxes that the store's interning table holds after the occurrence. */
  internedEntries: number;
  /**
   * The statement ASTs open on the store's interning table after the
   * occurrence. Every execution disposes its statement, so the count is `0`;
   * a statement that stays open holds every chunk of kept fragments that a
   * release lists after it opened.
   */
  openStatements: number;
}

/**
 * Marks of the store's interning table after the last occurrence
 * (`FrameStore.markLiveOwners`), which visit every interned node and syntax
 * that the live owners reach and delete nothing.
 */
export interface FleetMark {
  /** The elapsed time of each mark, in milliseconds, in the order the marks ran. */
  durationsMs: number[];
  /**
   * The CPU time of the main thread in each mark, in milliseconds. A mark
   * runs on the main thread alone, so this is the elapsed time of a mark on
   * a machine that runs nothing else.
   */
  cpuMs: number[];
  /** The holders outside the query grammar that one mark entered. */
  holders: number;
  /** The references to query nodes that one mark followed. */
  references: number;
  /** The nodes and syntaxes the table holds. */
  entries: number;
  /** The entries that the mark did not reach. */
  unreached: number;
  /** The values that the mark could not enter, by class name, with `Function` for a function. */
  unentered: Record<string, number>;
}

/**
 * One step of a `FLEET_RELEASE_AFTER` or `FLEET_CHURN` run: a release of the
 * store's interning table (`FrameStore.releaseInterned`), or a store update
 * that may release it.
 */
export interface FleetRelease {
  /** What the step did. */
  step: string;
  /** The elapsed time of the step in milliseconds: the mark and the deletions of a release, or the whole store update with its release. */
  stepMs: number;
  /** Whether the step marked and released the table. An update that disposes no owner does not. */
  marked: boolean;
  /** The table entries before the step. */
  entries: number;
  /** The entries the step deleted. */
  released: number;
  /**
   * The released entries that an object still held after a forced
   * collection, by node kind or syntax position. The worker fails when it
   * is not empty.
   */
  held: Record<string, number>;
  /**
   * The entries that the occurrence after the step stored in the table;
   * `null` when no occurrence followed.
   */
  storedByNextOccurrence: number | null;
}

/** One thread's live heap and buffers after forced collection, and its fragment programs and codes. */
export interface ThreadSummary {
  threadId: number;
  /** V8's used heap size (`used_heap_size`). */
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  programs: FragmentProgramCounts;
}

/** The summary of a probed thread that counted its programs. */
export function threadSummary(thread: ThreadMemory): ThreadSummary {
  if (thread.programs === null) {
    throw new TypeError(`Thread ${thread.threadId} did not count its fragment programs.`);
  }
  return {
    threadId: thread.threadId,
    heapUsed: thread.heap.used_heap_size,
    external: thread.external,
    arrayBuffers: thread.arrayBuffers,
    programs: thread.programs,
  };
}

/** The worker's output for one workflow count. */
export interface FleetResult {
  action: 'record' | 'measure';
  workflows: number;
  occurrences: number;
  /** Workflows of each kind. */
  kinds: Record<string, number>;
  files: number;
  viewCompilations: number;
  queries: number;
  emittedRecords: number;
  emittedMetrics: number;
  /** Before the store, views, and engine exist. */
  loaded: FleetMemory;
  /** After the store resolved every view, before the first occurrence, after forced collection. */
  prepared: FleetMemory;
  /** Loading the store and resolving the views, and recording the catalog when recording. */
  preparationMs: number;
  ticks: TickResult[];
  /** After the last occurrence and forced collection, before the census. */
  final: FleetMemory;
  census: Census;
  censusMs: number;
  /** SQL worker threads; 0 runs in-memory plans on the main thread. */
  sqlWorkers: number;
  /** The shared arena budget; 0 without an arena. */
  arenaMiB: number;
  /** The arena's counters after the last occurrence; `null` without an arena. */
  arena: {
    arena: SharedArenaStats;
    publications: ArenaPublicationsStats;
    tasks: SQLWorkerArenaStats;
  } | null;
  heapSnapshot: string | null;
  /**
   * The main thread, then each SQL worker thread that answered the probe by
   * thread ID, after the last occurrence and forced collection.
   */
  threads: ThreadSummary[];
  /** The prepared and kept statements of the live owners by family, after the last occurrence. */
  statements: StatementFamilyCounts;
  /** Every thread's isolate statistics and the process map, with `FLEET_MEMORY_DETAIL=1`; otherwise `null`. */
  memoryDetail: ProcessMemory | null;
  /** The marks of the interning table, with `FLEET_MARK=1`; otherwise `null`. */
  mark: FleetMark | null;
  /** The steps of a `FLEET_RELEASE_AFTER` or `FLEET_CHURN` run, in order; empty otherwise. */
  releases: FleetRelease[];
}

const MiB = 2 ** 20;

/** The per-workflow change between two counts: bytes, statements, programs and codes per added workflow. */
export interface Slope {
  from: number;
  to: number;
  heapUsed: number;
  arrayBuffers: number;
  external: number;
  rss: number;
  planBufferBytes: number;
  keptRegions: number;
  /** The used heap of each SQL worker thread, by position after the main thread; `null` where a count lacks the thread. */
  workerHeapUsed: (number | null)[];
  /** The `arrayBuffers` of every SQL worker thread together. */
  workerArrayBuffers: number;
  /** Prepared statements, then distinct kept statements. */
  prepared: number;
  kept: number;
  /** Live fragment programs and codes of every thread together. */
  programs: number;
  codes: number;
}

/** The prepared statements of every family. */
function preparedTotal(statements: StatementFamilyCounts): number {
  return sum(STATEMENT_FAMILIES, (family) => statements.prepared[family]);
}

/** The SQL worker threads of `result`, after the main thread. */
function workerThreads(result: FleetResult): readonly ThreadSummary[] {
  return result.threads.slice(1);
}

/** The sum of `pick` over `items`. */
function sum<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((total, item) => total + pick(item), 0);
}

/** The slope from `previous` to `result`. */
function slope(previous: FleetResult, result: FleetResult): Slope {
  const workflows = result.workflows - previous.workflows;
  const per = (pick: (result: FleetResult) => number) =>
    (pick(result) - pick(previous)) / workflows;
  const workers = Math.max(workerThreads(previous).length, workerThreads(result).length);
  return {
    from: previous.workflows,
    to: result.workflows,
    heapUsed: per((r) => r.final.heapUsed),
    arrayBuffers: per((r) => r.final.arrayBuffers),
    external: per((r) => r.final.external),
    rss: per((r) => r.final.rss),
    planBufferBytes: per((r) => r.census.planBuffers.bytes),
    keptRegions: per((r) => r.final.keptRegions),
    workerHeapUsed: Array.from({ length: workers }, (_, index) => {
      const before = workerThreads(previous)[index];
      const after = workerThreads(result)[index];
      return before === undefined || after === undefined
        ? null
        : (after.heapUsed - before.heapUsed) / workflows;
    }),
    workerArrayBuffers: per((r) => sum(workerThreads(r), (thread) => thread.arrayBuffers)),
    prepared: per((r) => preparedTotal(r.statements)),
    kept: per((r) => r.statements.keptTotal),
    programs: per((r) => sum(r.threads, (thread) => thread.programs.programs)),
    codes: per((r) => sum(r.threads, (thread) => thread.programs.codes)),
  };
}

/**
 * The per-workflow slope of each final measurement between consecutive
 * counts, ascending by count, and between the smallest and the largest
 * count when there are more than two.
 */
export function slopes(results: readonly FleetResult[]): Slope[] {
  const sorted = [...results].sort((a, b) => a.workflows - b.workflows);
  const consecutive = sorted.slice(1).map((result, index) => slope(sorted[index]!, result));
  return sorted.length > 2 ? [...consecutive, slope(sorted[0]!, sorted.at(-1)!)] : consecutive;
}

/** A Markdown table with right-aligned columns. */
export function markdownTable(
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]!.length)),
  );
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell, column) => cell.padStart(widths[column]!)).join(' | ')} |`;
  return [
    line(header),
    `| ${widths.map((width) => `${'-'.repeat(width - 1)}:`).join(' | ')} |`,
    ...rows.map(line),
  ].join('\n');
}

const mib = (bytes: number) => (bytes / MiB).toFixed(1);

/** The median of `values`, which holds at least one value. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
const kb = (bytes: number) => (bytes / 1000).toFixed(1);

/** The report's name of each statement family. */
const FAMILY_LABELS: Record<StatementFamily, string> = {
  clickhouse: 'ClickHouse',
  transition: 'transition',
  record_emit: 'record emit',
  settled_emit: 'settled emit',
  other: 'other in-memory',
};

/**
 * Markdown tables of the final memory, each occurrence's allocation and
 * collections, the object counts when taken, the statements by family, each
 * thread's heap, programs and codes, and per-workflow slopes.
 */
export function formatReport(results: readonly FleetResult[]): string {
  const sorted = [...results].sort((a, b) => a.workflows - b.workflows);
  const memoryTable = markdownTable(
    [
      'workflows',
      'heapUsed MiB',
      'first-occurrence heapUsed MiB',
      'arrayBuffers MiB',
      'external MiB',
      'RSS MiB',
      'plan buffers MiB',
      'kept regions MiB',
      'steady CPU ms/workflow',
      'steady process CPU ms/workflow',
      'last-occurrence allocated KB/workflow',
      'last-occurrence GC ms/workflow',
    ],
    sorted.map((result) => {
      const steady = result.ticks.slice(1);
      const last = result.ticks.at(-1)!;
      const perWorkflow = (pick: (tick: TickResult) => number) =>
        steady.length === 0
          ? '-'
          : (
              steady.reduce((sum, tick) => sum + pick(tick), 0) /
              steady.length /
              result.workflows
            ).toFixed(2);
      return [
        String(result.workflows),
        mib(result.final.heapUsed),
        mib(result.ticks[0]!.memory.heapUsed),
        mib(result.final.arrayBuffers),
        mib(result.final.external),
        mib(result.final.rss),
        mib(result.census.planBuffers.bytes),
        mib(result.final.keptRegions),
        perWorkflow((tick) => tick.mainThreadCpuMs),
        perWorkflow((tick) => tick.processCpuMs),
        kb(last.allocation.bytes / result.workflows),
        (last.allocation.all.ms / result.workflows).toFixed(3),
      ];
    }),
  );
  const occurrenceTable = markdownTable(
    [
      'workflows',
      'occurrence',
      'allocated MiB',
      'allocated KB/wf',
      'in runs KB/wf',
      'minor GCs',
      'minor GC ms',
      'major GCs',
      'major GC ms',
      'GC pause % of main-thread CPU',
    ],
    sorted.flatMap((result) =>
      result.ticks.map((tick, index) => [
        String(result.workflows),
        String(index + 1),
        mib(tick.allocation.bytes),
        kb(tick.allocation.bytes / result.workflows),
        kb(tick.runAllocatedBytes / result.workflows),
        String(tick.allocation.minor.count),
        tick.allocation.minor.ms.toFixed(0),
        String(tick.allocation.major.count),
        tick.allocation.major.ms.toFixed(0),
        ((100 * tick.allocation.all.ms) / tick.mainThreadCpuMs).toFixed(1),
      ]),
    ),
  );
  const counted = sorted.filter((result) => result.census.counts !== null);
  const names = Object.keys(counted[0]?.census.counts ?? {}) as CensusClass[];
  const countsTable =
    counted.length === 0
      ? null
      : markdownTable(
          ['workflows', ...names],
          counted.map((result) => [
            String(result.workflows),
            ...names.map((name) => String(result.census.counts![name])),
          ]),
        );
  const statementTable = markdownTable(
    [
      'workflows',
      'prepared',
      'kept',
      ...STATEMENT_FAMILIES.map((family) => `${FAMILY_LABELS[family]} kept / prepared`),
    ],
    sorted.map(({ workflows, statements }) => [
      String(workflows),
      String(preparedTotal(statements)),
      String(statements.keptTotal),
      ...STATEMENT_FAMILIES.map(
        (family) => `${statements.kept[family]} / ${statements.prepared[family]}`,
      ),
    ]),
  );
  const threadTable = markdownTable(
    [
      'workflows',
      'thread',
      'heapUsed MiB',
      'arrayBuffers MiB',
      'external MiB',
      'programs',
      'kept programs',
      'codes',
      'compiled codes',
    ],
    sorted.flatMap((result) =>
      result.threads.map((thread, index) => [
        String(result.workflows),
        index === 0 ? 'main' : `worker ${index}`,
        mib(thread.heapUsed),
        mib(thread.arrayBuffers),
        mib(thread.external),
        String(thread.programs.programs),
        String(thread.programs.keptPrograms),
        String(thread.programs.codes),
        String(thread.programs.compiledCodes),
      ]),
    ),
  );
  const slopeRows = slopes(sorted);
  const workers = Math.max(0, ...slopeRows.map((row) => row.workerHeapUsed.length));
  const slopeTable = markdownTable(
    [
      'workflows',
      'heapUsed KB/wf',
      'arrayBuffers KB/wf',
      'external KB/wf',
      'RSS KB/wf',
      'plan buffers KB/wf',
      'kept regions KB/wf',
      ...Array.from({ length: workers }, (_, index) => `worker ${index + 1} heapUsed KB/wf`),
      'worker arrayBuffers KB/wf',
      'prepared/wf',
      'kept/wf',
      'programs/wf',
      'codes/wf',
    ],
    slopeRows.map((slope) => [
      `${slope.from} → ${slope.to}`,
      kb(slope.heapUsed),
      kb(slope.arrayBuffers),
      kb(slope.external),
      kb(slope.rss),
      kb(slope.planBufferBytes),
      kb(slope.keptRegions),
      ...Array.from({ length: workers }, (_, index) => {
        const heap = slope.workerHeapUsed[index];
        return heap === undefined || heap === null ? '-' : kb(heap);
      }),
      kb(slope.workerArrayBuffers),
      slope.prepared.toFixed(2),
      slope.kept.toFixed(2),
      slope.programs.toFixed(2),
      slope.codes.toFixed(2),
    ]),
  );
  const marked = sorted.filter((result) => result.mark !== null);
  const markTable =
    marked.length === 0
      ? null
      : markdownTable(
          [
            'workflows',
            'first mark ms',
            'median mark ms',
            'median mark CPU ms',
            'holders entered',
            'references followed',
            'table entries',
            'reached',
            'not reached',
          ],
          marked.map((result) => {
            const mark = result.mark!;
            return [
              String(result.workflows),
              mark.durationsMs[0]!.toFixed(1),
              median(mark.durationsMs).toFixed(1),
              median(mark.cpuMs).toFixed(1),
              String(mark.holders),
              String(mark.references),
              String(mark.entries),
              String(mark.entries - mark.unreached),
              String(mark.unreached),
            ];
          }),
        );
  const released = sorted.filter((result) => result.releases.length > 0);
  const releaseTable =
    released.length === 0
      ? null
      : markdownTable(
          [
            'workflows',
            'step',
            'step ms',
            'marked',
            'entries before',
            'entries after',
            'released',
            'held after release',
            'stored by next occurrence',
          ],
          released.flatMap((result) =>
            result.releases.map((release) => [
              String(result.workflows),
              release.step,
              release.stepMs.toFixed(1),
              release.marked ? 'yes' : 'no',
              String(release.entries),
              String(release.entries - release.released),
              String(release.released),
              String(Object.values(release.held).reduce((sum, count) => sum + count, 0)),
              release.storedByNextOccurrence === null ? '' : String(release.storedByNextOccurrence),
            ]),
          ),
        );
  return [
    memoryTable,
    occurrenceTable,
    countsTable,
    statementTable,
    threadTable,
    slopeRows.length === 0 ? null : slopeTable,
    markTable,
    releaseTable,
  ]
    .filter((part) => part !== null)
    .join('\n\n');
}
