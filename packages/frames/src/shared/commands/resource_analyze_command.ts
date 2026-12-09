import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import {
  planDemandRecordInputSchema,
  type AnalyzeConsumer,
  type AnalyzeCost,
  type ConsumerAnalysis,
  type ConsumerCost,
  type NotAnalyzed,
  type PlanDemandInput,
  type PlanDemandRecordInput,
  type PlanExecutionInput,
  type ResourceAnalysisRow,
  type ResourceAnalyzeOptions,
  type ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { parseDuration } from '@noemata/std/duration.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { PlanDemandLevel } from '../db/plan_demand_record.ts';
import { qualifiedResourceName } from '../db/resources/declared_resources.ts';
import {
  analyzePlanDemand,
  viewTableAlias,
  type DeclarationDemandAnalysis,
  type PlanDemandDriver,
  type PlanDemandLevelGroup,
} from '../db/resources/plan_demand_analysis.ts';
import type { FrameStore, ResourceEntriesListing } from '../store/frame_store.ts';
import { FrameNotFoundError } from '../store/frame_store_errors.ts';
import { ViewLookupHost } from '../store/view_lookup_host.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';

/** The window a host reads demands and executions over when the arguments name none. */
const DEFAULT_WINDOW = '24h';

/** The demand records and executions that `resource analyze` reads. */
export interface ResourceAnalyzeInputs {
  demands: PlanDemandInput[];
  executions: PlanExecutionInput[];
}

/** A resources file that no workspace file holds, which a store for the analysis adds. */
export interface AnalysisFile {
  path: string;
  text: string;
}

/** The overlay text and files that a store for the analysis applies over the deployment's files. */
export interface AnalysisOverlay {
  /** Overlay text by overlay path, applied after the overrides files on disk. */
  injected: ReadonlyMap<string, string>;
  files: readonly AnalysisFile[];
}

/** What `resource analyze` reads from its host. */
export interface ResourceAnalyzeHost {
  /** The store of the deployment's files, which lists the declarations. */
  frameStore(): Promise<FrameStore>;
  /**
   * Opens a store over {@link frameStore}'s files with `overlay` applied when
   * the overlay adds files. The command derives a store from {@link frameStore}
   * when the overlay adds no files. The host disposes opened stores when the
   * run ends.
   */
  openStore(overlay: AnalysisOverlay): Promise<FrameStore>;
  /** The driver the levels compile with, which shapes installed rollups and columns. */
  driver(): Promise<PlanDemandDriver>;
  /**
   * Reads the demand records and executions of the last `windowMs`
   * milliseconds, or `null` for a host that cannot query the deployment.
   */
  readonly inputs:
    ((windowMs: number, signal: AbortSignal) => Promise<ResourceAnalyzeInputs>) | null;
}

/** The context fields `resource analyze` reads. */
export type ResourceAnalyzeContext = Pick<
  CommandContext<ResourceAnalyzeOptions, never, ResourceAnalyzeHost>,
  'args' | 'io' | 'signal' | 'host'
>;

/** A declaration the command reports. */
interface ReportedDeclaration {
  readonly ref: string;
  readonly kind: 'rollup' | 'column';
  readonly enabled: boolean;
  readonly source: 'file' | 'input';
}

/** The executions of one plan with one bucket width and window length by one consumer, summed. */
interface ExecutionRow {
  readonly plan: string;
  readonly bucketSeconds: number;
  readonly windowSeconds: number;
  /** The page or workflow that ran the executions; `null` for executions of neither. */
  readonly consumer: AnalyzeConsumer | null;
  readonly cost: AnalyzeCost;
}

/** The distinct levels of the plans of one bucket width and window length. */
interface LevelGroup {
  readonly group: PlanDemandLevelGroup;
  readonly levels: PlanDemandLevel[];
  /** The index in {@link levels} of each level, by {@link levelKey}. */
  readonly index: Map<string, number>;
}

/** No discovery: the analysis installs each candidate itself and reads no installed resource. */
const NO_DISCOVERY: Pick<DBEngine, 'discover'> = {
  discover: (instance) => Promise.resolve(instance),
};

const recordValidator = createValidatorFromSchema(planDemandRecordInputSchema);

/** Whether `value` is a plan demand record body. */
function isDemandRecord(value: unknown): value is PlanDemandRecordInput {
  return recordValidator.validate(value).errors.length === 0;
}

/**
 * Reports which plan levels the checkout's rollup and column declarations
 * answer. Each distinct level is analyzed once per bucket width and window
 * length. The command attributes each result to executions for plans with
 * that level. Each level compiles under a window of `window_seconds` ending
 * at `reference_time`.
 *
 * A level is analyzed in the view of the frame its recorded `view_table`
 * names, for every reported declaration that routing reaches from that
 * table. A level without a `view_table`, or whose frame or table the
 * checkout no longer has, is analyzed in the view of each frame that hosts
 * reported declarations and counted in
 * `levels_without_view_table`.
 *
 * Unless `include_disabled` is `false`, disabled entries are enabled in an
 * overlay for analysis. Declarations in `resources` are also added or
 * replaced in that overlay. A declaration whose resources file is absent from
 * the workspace is analyzed by adding the file to the store.
 *
 * @throws {CommandRequestError} when the arguments hold neither demands nor
 *   executions and the host cannot read them, or a demand record is not a
 *   plan demand record.
 */
export async function analyzeResources(
  context: ResourceAnalyzeContext,
): Promise<ResourceAnalyzeResult> {
  const { args, io, signal, host } = context;
  const inputs = await analyzeInputs(args, host, signal);
  const base = await host.frameStore();
  const listing = await base.listResourceEntries(ALL_CATALOG_FILES);
  signal.throwIfAborted();
  for (const [path, errors] of listing.errors) {
    for (const error of errors) {
      io.log('error', `${path}: ${error.message}`);
    }
  }
  const includeDisabled = args.include_disabled ?? true;
  const only = args.resource_refs === undefined ? null : new Set(args.resource_refs);
  const { declarations, overlay } = reportedDeclarations(listing, args, includeDisabled, only);
  using owned = new DisposableStack();
  // The derived store rereads only resources files whose injected overlay changes.
  const store =
    overlay.files.length > 0
      ? await host.openStore(overlay)
      : overlay.injected.size > 0
        ? owned.adopt(base.withInjectedOverlays(overlay.injected), (derived) => derived.dispose())
        : base;
  const frames = await declarationFrames(store, listing, declarations, store !== base);
  signal.throwIfAborted();

  const rows = executionRows(inputs.executions);
  const demands = demandRecords(inputs.demands);
  const referenceTime = args.reference_time ?? Date.now();
  const groups = levelGroups(rows, demands, referenceTime);

  const outcomes = new Map<string, LevelOutcome[]>();
  for (const [key, group] of groups) {
    outcomes.set(
      key,
      group.levels.map(() => ({ declarations: new Map(), unbound: false, viewTable: true })),
    );
  }
  if (frames.size > 0 && groups.size > 0) {
    const driver = await host.driver();
    using lookups = new ViewLookupHost(store);
    const instances = new Map<string, Promise<ViewInstanceNode>>();
    // Resolves the view of `frame` once.
    const instanceOf = (frame: string) => {
      let instance = instances.get(frame);
      if (instance === undefined) {
        instance = lookups.discover(NO_DISCOVERY, () => store.getRouteInvocation(frame, {}));
        instances.set(frame, instance);
      }
      return instance;
    };
    const analyze = (
      instance: ViewInstanceNode,
      refs: ReadonlySet<string>,
      selected: ReadonlyMap<string, readonly number[]>,
    ) => {
      const keys = [...selected.keys()];
      const analysis = analyzePlanDemand({
        driver,
        instance,
        declarations: refs,
        groups: keys.map((key) => {
          const { group } = groups.get(key)!;
          return { ...group, levels: selected.get(key)!.map((at) => group.levels[at]!) };
        }),
      });
      analysis.groups.forEach(({ levels }, index) => {
        const key = keys[index]!;
        const indices = selected.get(key)!;
        const levelOutcomes = outcomes.get(key)!;
        levels.forEach((level, at) => {
          if (!('declarations' in level)) {
            return;
          }
          const outcome = levelOutcomes[indices[at]!]!;
          if (level.unbound_placeholders.length > 0) {
            outcome.unbound = true;
          }
          if (level.view_table === null) {
            outcome.viewTable = false;
          }
          for (const declaration of level.declarations) {
            if (refs.has(declaration.declaration)) {
              outcome.declarations.set(declaration.declaration, declaration);
            }
          }
        });
      });
    };
    const located = levelFrames(groups);
    // The levels analyzed without their view table, by group key.
    const unlocated = located.get(null) ?? new Map<string, number[]>();
    located.delete(null);
    const reported = new Set(declarations.keys());
    // The views resolve concurrently, so their file reads share round trips.
    const resolved = await Promise.all(
      [...located].map(async ([frame, selected]) => ({
        // A missing frame can remain in recorded demand after removal from the checkout.
        instance: await instanceOf(frame!).catch((error: unknown) => {
          if (!FrameNotFoundError.is(error)) {
            throw error;
          }
          return null;
        }),
        selected,
      })),
    );
    signal.throwIfAborted();
    for (const { instance, selected } of resolved) {
      const found = new Map<string, number[]>();
      for (const [key, indices] of selected) {
        const { levels } = groups.get(key)!;
        for (const at of indices) {
          const level = levels[at]!;
          const into =
            instance !== null &&
            level.view_table !== undefined &&
            viewTableAlias(instance, level.view_table, level.table) !== undefined
              ? found
              : unlocated;
          let list = into.get(key);
          if (list === undefined) {
            list = [];
            into.set(key, list);
          }
          list.push(at);
        }
      }
      if (instance !== null && found.size > 0) {
        analyze(instance, reported, found);
      }
    }
    if (unlocated.size > 0) {
      const views = await Promise.all(
        [...frames].map(async ([frame, refs]) => ({ instance: await instanceOf(frame), refs })),
      );
      signal.throwIfAborted();
      for (const { instance, refs } of views) {
        analyze(instance, refs, unlocated);
      }
    }
  }
  return attribute({ rows, demands, groups, declarations, outcomes });
}

/**
 * The described levels of `groups` by the frame of their recorded
 * `view_table`, then by group key, as indices into the group's levels. The
 * levels without a `view_table` are under `null`.
 */
function levelFrames(
  groups: ReadonlyMap<string, LevelGroup>,
): Map<string | null, Map<string, number[]>> {
  const frames = new Map<string | null, Map<string, number[]>>();
  for (const [key, { levels }] of groups) {
    levels.forEach((level, at) => {
      if ('refused' in level) {
        return;
      }
      const viewTable = level.view_table;
      const frame = viewTable === undefined ? null : viewTable.slice(0, viewTable.lastIndexOf('#'));
      let byGroup = frames.get(frame);
      if (byGroup === undefined) {
        byGroup = new Map();
        frames.set(frame, byGroup);
      }
      let indices = byGroup.get(key);
      if (indices === undefined) {
        indices = [];
        byGroup.set(key, indices);
      }
      indices.push(at);
    });
  }
  return frames;
}

/** The inputs of the arguments, or those the host reads over `args.window`. */
async function analyzeInputs(
  args: ResourceAnalyzeOptions,
  host: ResourceAnalyzeHost,
  signal: AbortSignal,
): Promise<ResourceAnalyzeInputs> {
  if (args.demands !== undefined || args.executions !== undefined) {
    return { demands: args.demands ?? [], executions: args.executions ?? [] };
  }
  if (host.inputs === null) {
    throw new CommandRequestError(
      'Pass `demands` and `executions`: this host cannot read them from the deployment.',
    );
  }
  return host.inputs(parseDuration(args.window ?? DEFAULT_WINDOW), signal);
}

/**
 * The declarations to report and the overlay that enables or adds the ones a
 * file does not hold enabled: each `rollup` and `column` entry of `listing`
 * that is enabled, or disabled when `includeDisabled`, and each declaration
 * of `args.resources`, restricted to `only` when given.
 */
function reportedDeclarations(
  listing: ResourceEntriesListing,
  args: ResourceAnalyzeOptions,
  includeDisabled: boolean,
  only: ReadonlySet<string> | null,
): { declarations: Map<string, ReportedDeclaration>; overlay: AnalysisOverlay } {
  const declarations = new Map<string, ReportedDeclaration>();
  // The override entries of each resources file, by file path.
  const overrides = new Map<string, Record<string, unknown>>();
  const entriesOf = (path: string) => {
    let entries = overrides.get(path);
    if (entries === undefined) {
      entries = {};
      overrides.set(path, entries);
    }
    return entries;
  };
  const paths = new Set(listing.files.map(({ path }) => path));
  for (const file of listing.files) {
    for (const entry of file.entries) {
      const { resource } = entry;
      const kind = 'rollup' in resource ? 'rollup' : 'column' in resource ? 'column' : null;
      const ref = qualifiedResourceName(file.path, entry.key);
      if (kind === null || (only !== null && !only.has(ref))) {
        continue;
      }
      if (!entry.enabled && !includeDisabled) {
        continue;
      }
      declarations.set(ref, { ref, kind, enabled: entry.enabled, source: 'file' });
      if (!entry.enabled) {
        entriesOf(file.path)[entry.key] = { enabled: true };
      }
    }
  }
  // Files that no workspace file holds, by path.
  const added = new Map<string, Record<string, unknown>>();
  for (const input of args.resources ?? []) {
    if (only !== null && !only.has(input.ref)) {
      continue;
    }
    const hash = input.ref.lastIndexOf('#');
    if (hash <= 0) {
      throw new CommandRequestError(`"${input.ref}" is not a <resources file>#<key> reference.`);
    }
    const path = input.ref.slice(0, hash);
    const key = input.ref.slice(hash + 1);
    const kind =
      'rollup' in input.resource ? 'rollup' : 'column' in input.resource ? 'column' : null;
    if (kind === null) {
      continue;
    }
    declarations.set(input.ref, { ref: input.ref, kind, enabled: input.enabled, source: 'input' });
    const entry = { ...input.resource, enabled: true };
    if (paths.has(path)) {
      entriesOf(path)[key] = entry;
    } else {
      let entries = added.get(path);
      if (entries === undefined) {
        entries = {};
        added.set(path, entries);
      }
      entries[key] = entry;
    }
  }
  const injected = new Map<string, string>();
  for (const [path, resources] of overrides) {
    const overlayPath = overlayPathFor(path);
    if (overlayPath !== null) {
      injected.set(overlayPath, JSON.stringify({ resources }));
    }
  }
  const files = [...added].map(([path, resources]) => ({
    path,
    text: JSON.stringify({ resources }),
  }));
  return { declarations, overlay: { injected, files } };
}

/**
 * The refs of the reported declarations by the frame that hosts their
 * resources file, as `store` resolves the files. `relisted` reads the
 * listing of `store` again, because its overlay may add files.
 */
async function declarationFrames(
  store: FrameStore,
  listing: ResourceEntriesListing,
  declarations: ReadonlyMap<string, ReportedDeclaration>,
  relisted: boolean,
): Promise<Map<string, Set<string>>> {
  const files = relisted
    ? (await store.listResourceEntries(ALL_CATALOG_FILES)).files
    : listing.files;
  const frames = new Map<string, Set<string>>();
  for (const file of files) {
    for (const entry of file.entries) {
      const ref = qualifiedResourceName(file.path, entry.key);
      if (!declarations.has(ref)) {
        continue;
      }
      let refs = frames.get(file.frameId);
      if (refs === undefined) {
        refs = new Set();
        frames.set(file.frameId, refs);
      }
      refs.add(ref);
    }
  }
  return frames;
}

/**
 * The executions summed by plan, bucket width, window length and consumer, in
 * input order. A row with a `workflow` belongs to the workflow, a row with
 * only a `frame_id` to the page.
 */
function executionRows(executions: readonly PlanExecutionInput[]): ExecutionRow[] {
  const rows = new Map<string, ExecutionRow>();
  for (const execution of executions) {
    const consumer = consumerOf(execution);
    const key = `${execution.plan}\u0000${execution.bucket_seconds}\u0000${execution.window_seconds}\u0000${consumerKey(consumer)}`;
    const known = rows.get(key);
    const cost = {
      executions: execution.count,
      read_rows: execution.read_rows,
      read_bytes: execution.read_bytes,
      server_ms: execution.server_ms,
    };
    rows.set(key, {
      plan: execution.plan,
      bucketSeconds: execution.bucket_seconds,
      windowSeconds: execution.window_seconds,
      consumer,
      cost: known === undefined ? cost : addCost(known.cost, cost),
    });
  }
  return [...rows.values()];
}

/** The consumer of `execution`: its workflow, else its page, else `null`. */
function consumerOf(execution: PlanExecutionInput): AnalyzeConsumer | null {
  if (execution.workflow !== undefined && execution.workflow !== '') {
    return { workflow: { ref: execution.workflow } };
  }
  if (execution.frame_id !== undefined && execution.frame_id !== '') {
    return { page: { frame_id: execution.frame_id } };
  }
  return null;
}

/** A key that identifies `consumer` among the consumers of the input. */
function consumerKey(consumer: AnalyzeConsumer | null): string {
  if (consumer === null) {
    return '';
  }
  return 'workflow' in consumer
    ? `workflow:${consumer.workflow.ref}`
    : `page:${consumer.page.frame_id}`;
}

/** The demand record of each plan, parsed and validated. */
function demandRecords(demands: readonly PlanDemandInput[]): Map<string, PlanDemandRecordInput> {
  const records = new Map<string, PlanDemandRecordInput>();
  for (const { plan, demand } of demands) {
    let record: unknown = demand;
    if (typeof demand === 'string') {
      try {
        record = JSON.parse(demand);
      } catch (error) {
        throw new CommandRequestError(`The demand record of plan ${plan} is not JSON.`, {
          cause: error,
        });
      }
    }
    if (!isDemandRecord(record)) {
      throw new CommandRequestError(
        `The demand record of plan ${plan} is not a plan demand record.`,
      );
    }
    records.set(plan, record);
  }
  return records;
}

/** The group key of a bucket width and window length. */
function groupKey(bucketSeconds: number, windowSeconds: number): string {
  return `${bucketSeconds}/${windowSeconds}`;
}

/** The content key of a described level. */
function levelKey(level: Exclude<PlanDemandLevel, { refused: unknown }>): string {
  return JSON.stringify([
    level.table,
    level.view_table ?? null,
    level.timestamp ?? null,
    level.group_by,
    level.where,
    level.aggregates,
    level.rows,
  ]);
}

/**
 * The distinct described levels of the plans of `rows`, by the bucket width
 * and window length of each row. A group with a window ends at
 * `referenceTime`; the rows without a window form groups without one.
 */
function levelGroups(
  rows: readonly ExecutionRow[],
  demands: ReadonlyMap<string, PlanDemandRecordInput>,
  referenceTime: number,
): Map<string, LevelGroup> {
  const groups = new Map<string, LevelGroup>();
  for (const row of rows) {
    const record = demands.get(row.plan);
    if (record === undefined) {
      continue;
    }
    const windowSeconds = Math.max(row.windowSeconds, 0);
    const key = groupKey(row.bucketSeconds, windowSeconds);
    let group = groups.get(key);
    if (group === undefined) {
      const levels: PlanDemandLevel[] = [];
      group = {
        group: {
          levels,
          bucketMs: row.bucketSeconds > 0 ? row.bucketSeconds * 1000 : null,
          window:
            windowSeconds === 0 ? null : { lengthMs: windowSeconds * 1000, end: referenceTime },
        },
        levels,
        index: new Map(),
      };
      groups.set(key, group);
    }
    for (const level of record.levels) {
      if ('refused' in level) {
        continue;
      }
      const content = levelKey(level);
      if (!group.index.has(content)) {
        group.index.set(content, group.levels.length);
        group.levels.push(level);
      }
    }
  }
  return groups;
}

/** The outcome of each declaration on one analyzed level. */
type LevelOutcomes = ReadonlyMap<string, DeclarationDemandAnalysis>;

/** What the analyses report for one distinct level. */
interface LevelOutcome {
  /** The outcome of each reported declaration. */
  readonly declarations: Map<string, DeclarationDemandAnalysis>;
  /** Whether the level reads a placeholder without a value. */
  unbound: boolean;
  /** Whether the level compiled over its recorded view table. */
  viewTable: boolean;
}

/**
 * The results of the command: each execution row's cost attributed to the
 * declarations that answer a level of its plan, by plan and consumer, and to
 * each consumer by declaration; the skip codes of the other declarations; and
 * the rows that were not analyzed.
 */
function attribute(inputs: {
  rows: readonly ExecutionRow[];
  demands: ReadonlyMap<string, PlanDemandRecordInput>;
  groups: ReadonlyMap<string, LevelGroup>;
  declarations: ReadonlyMap<string, ReportedDeclaration>;
  outcomes: ReadonlyMap<string, readonly LevelOutcome[]>;
}): ResourceAnalyzeResult {
  const { rows, demands, groups, declarations, outcomes } = inputs;
  let withoutViewTable = 0;
  for (const levels of outcomes.values()) {
    for (const level of levels) {
      if (!level.viewTable) {
        withoutViewTable += 1;
      }
    }
  }

  let total = NO_COST;
  const notAnalyzed = new Map<NotAnalyzed['reason'], { plans: Set<string>; cost: AnalyzeCost }>();
  const skip = (reason: NotAnalyzed['reason'], row: ExecutionRow) => {
    let entry = notAnalyzed.get(reason);
    if (entry === undefined) {
      entry = { plans: new Set(), cost: NO_COST };
      notAnalyzed.set(reason, entry);
    }
    entry.plans.add(row.plan);
    entry.cost = addCost(entry.cost, row.cost);
  };
  // The plans with a level that reads a placeholder without a value.
  const unboundPlans = new Set<string>();
  // The answered cost of each declaration by plan, and by consumer key within the plan.
  const answered = new Map<string, Map<string, Map<string, ConsumerCost>>>();
  // Each consumer's totals and answered cost by declaration, by consumer key.
  const consumers = new Map<
    string,
    { consumer: AnalyzeConsumer; totals: AnalyzeCost; declarations: Map<string, AnalyzeCost> }
  >();
  const skipped = new Map<string, Map<string, Set<string>>>();
  for (const ref of declarations.keys()) {
    answered.set(ref, new Map());
    skipped.set(ref, new Map());
  }
  for (const row of rows) {
    total = addCost(total, row.cost);
    const key = consumerKey(row.consumer);
    let consumer = row.consumer === null ? undefined : consumers.get(key);
    if (row.consumer !== null) {
      if (consumer === undefined) {
        consumer = { consumer: row.consumer, totals: NO_COST, declarations: new Map() };
        consumers.set(key, consumer);
      }
      consumer.totals = addCost(consumer.totals, row.cost);
    }
    const record = demands.get(row.plan);
    if (record === undefined) {
      skip('no_demand', row);
      continue;
    }
    const levelGroupKey = groupKey(row.bucketSeconds, Math.max(row.windowSeconds, 0));
    const group = groups.get(levelGroupKey)!;
    const levelOutcomes = outcomes.get(levelGroupKey)!;
    const analyzed: LevelOutcomes[] = [];
    let refused = false;
    let placeholders = false;
    for (const level of record.levels) {
      if ('refused' in level) {
        refused = true;
        continue;
      }
      const outcome = levelOutcomes[group.index.get(levelKey(level))!]!;
      if (outcome.unbound) {
        placeholders = true;
      }
      analyzed.push(outcome.declarations);
    }
    if (refused) {
      skip('refused', row);
    }
    if (placeholders) {
      unboundPlans.add(row.plan);
    }
    for (const ref of declarations.keys()) {
      const seen = analyzed.flatMap((level) => {
        const outcome = level.get(ref);
        return outcome === undefined ? [] : [outcome];
      });
      if (seen.length === 0) {
        continue;
      }
      if (seen.some((outcome) => 'answers' in outcome)) {
        const plans = answered.get(ref)!;
        let byConsumer = plans.get(row.plan);
        if (byConsumer === undefined) {
          byConsumer = new Map();
          plans.set(row.plan, byConsumer);
        }
        const known = byConsumer.get(key);
        byConsumer.set(key, {
          consumer: row.consumer,
          ...addCost(known ?? NO_COST, row.cost),
        });
        if (consumer !== undefined) {
          consumer.declarations.set(
            ref,
            addCost(consumer.declarations.get(ref) ?? NO_COST, row.cost),
          );
        }
        continue;
      }
      const codes = skipped.get(ref)!;
      for (const outcome of seen) {
        for (const { code } of 'skipped' in outcome ? outcome.skipped : []) {
          let plans = codes.get(code);
          if (plans === undefined) {
            plans = new Set();
            codes.set(code, plans);
          }
          plans.add(row.plan);
        }
      }
    }
  }

  const reported = [...declarations.values()].map((declaration): ResourceAnalysisRow => {
    const plans = [...answered.get(declaration.ref)!]
      .map(([plan, byConsumer]) => {
        const planConsumers = [...byConsumer.values()].sort(
          (a, b) =>
            b.server_ms - a.server_ms ||
            consumerKey(a.consumer).localeCompare(consumerKey(b.consumer)),
        );
        return {
          plan,
          ...planConsumers.reduce<AnalyzeCost>(addCost, NO_COST),
          consumers: planConsumers,
        };
      })
      .sort((a, b) => b.server_ms - a.server_ms || a.plan.localeCompare(b.plan));
    return {
      ref: declaration.ref,
      kind: declaration.kind,
      enabled: declaration.enabled,
      source: declaration.source,
      answered: plans,
      answered_totals: plans.reduce<AnalyzeCost>(addCost, NO_COST),
      skipped: [...skipped.get(declaration.ref)!]
        .map(([code, codePlans]) => ({ code, plans: codePlans.size }))
        .sort((a, b) => b.plans - a.plans || a.code.localeCompare(b.code)),
    };
  });
  reported.sort(
    (a, b) =>
      b.answered_totals.server_ms - a.answered_totals.server_ms || a.ref.localeCompare(b.ref),
  );
  const consumerRows = [...consumers.values()]
    .map(({ consumer, totals, declarations: costs }): ConsumerAnalysis => ({
      consumer,
      totals,
      declarations: [...costs]
        .map(([ref, cost]) => ({ ref, ...cost }))
        .sort((a, b) => b.server_ms - a.server_ms || a.ref.localeCompare(b.ref)),
    }))
    .sort(
      (a, b) =>
        b.totals.server_ms - a.totals.server_ms ||
        consumerKey(a.consumer).localeCompare(consumerKey(b.consumer)),
    );
  return {
    declarations: reported,
    consumers: consumerRows,
    not_analyzed: [...notAnalyzed].map(([reason, { plans, cost }]) => ({
      reason,
      plans: plans.size,
      ...cost,
    })),
    unbound_placeholder_plans: unboundPlans.size,
    levels_without_view_table: withoutViewTable,
    totals: total,
  };
}

const NO_COST: AnalyzeCost = { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 };

function addCost(a: AnalyzeCost, b: AnalyzeCost): AnalyzeCost {
  return {
    executions: a.executions + b.executions,
    read_rows: a.read_rows + b.read_rows,
    read_bytes: a.read_bytes + b.read_bytes,
    server_ms: a.server_ms + b.server_ms,
  };
}
