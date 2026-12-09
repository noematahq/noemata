import * as clack from '@clack/prompts';
import { counted } from '@noemata/std/counted.ts';
import {
  summarizeStep,
  type ResourceChange,
  type ResourceChangeKind,
} from '@noemata/clickhouse/shared/db/resources/resource_steps.ts';
import { acceleratorFields } from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import type {
  DeploymentResourcePlan,
  LedgerListing,
  RetiringObject,
  TableResourcePlan,
} from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { ResourceProgress } from '@noemata/clickhouse/shared/db/resources/run_resource_steps.ts';
import { parseEntryRef } from '@noemata/frames/shared/catalog/entry_ref.ts';

/** Whether any table of `tables` has a step. */
export function hasSteps(tables: readonly TableResourcePlan[]): boolean {
  return tables.some((table) => table.steps.length > 0);
}

/** Prints resource plans and installation progress. */
export interface ResourceReport {
  /**
   * Logs the refusals and notices of `plan`, the tables it adopts and
   * releases, the objects it changes, and the objects it retires. Skips a plan
   * with the same {@link resourceReviewKey} as the last plan it logged.
   */
  plan(plan: DeploymentResourcePlan, retiring: readonly RetiringObject[]): void;
  /** Logs the objects that prune steps remove. */
  prune(drops: readonly TableResourcePlan[]): void;
  /** Logs installation progress. */
  progress(progress: ResourceProgress): void;
  /** Stops the `count` level spinner, showing success or failure. */
  finish(succeeded: boolean): void;
}

/**
 * How much of a resource plan a report prints:
 * - `count`: one line per plan with the number of objects of each kind it
 *   changes or retires. On a terminal, a spinner starts with the first
 *   progress event and shows the latest step, mutation, or backfill progress
 *   until {@link ResourceReport.finish}.
 *   Without a terminal, the report prints the start of a backfill wait.
 * - `objects`: one line per changed object, named by its declaration, a line
 *   when the first step of a declaration starts, and mutation and backfill
 *   progress lines.
 * - `steps`: every planned step and each step as it starts, with physical
 *   object names, and mutation and backfill progress lines.
 *
 * Every level prints refusals, notices, adopted and released tables, and the
 * statements that create or change a declared table.
 */
type ResourceReportDetail = 'count' | 'objects' | 'steps';

/** Returns a report that prints plans and progress at `options.detail`. */
export function resourceReport(options: {
  detail: ResourceReportDetail;
  /** Disable the installation spinner when presenting a plan before approval. */
  spinner?: boolean;
}): ResourceReport {
  const changes = new Map<string, ShownChange>();
  const remember = (tables: readonly TableChanges[]) => {
    for (const { table, changes: tableChanges } of tables) {
      for (const change of tableChanges) {
        const key = progressKey(table, change.resource);
        if (!changes.has(key)) {
          changes.set(key, change);
        }
      }
    }
  };
  const logMutation = mutationLogger();
  const verboseProgress = verboseProgressReporter(logMutation);
  const started = new Set<string>();
  const spinner =
    options.detail === 'count' && options.spinner !== false && process.stdout.isTTY
      ? clack.spinner()
      : null;
  let spinning = false;
  let logged: string | null = null;
  /** Shows `line` on the spinner, starting it; returns `false` without a spinner. */
  const showOnSpinner = (line: string): boolean => {
    if (spinner === null) {
      return false;
    }
    if (!spinning) {
      spinner.start(INSTALLING);
      spinning = true;
    }
    spinner.message(`${INSTALLING}: ${line}`);
    return true;
  };
  /** Logs the changes of a plan or prune at the `count` or `objects` level. */
  const logShown = (shown: readonly TableChanges[], async: ReadonlySet<string>) => {
    if (options.detail === 'count') {
      logChangeCount(shown);
      return;
    }
    for (const message of formatTableChanges(shown, async)) {
      clack.log.step(message);
    }
  };
  return {
    plan(plan, retiring) {
      const key = resourceReviewKey(plan, retiring);
      if (key === logged) {
        return;
      }
      logged = key;
      const shown = tableChanges(plan.tables, retiring);
      remember(shown);
      for (const refusal of plan.refusals) {
        clack.log.error(
          `Resource "${refusal.resource}" on ${refusal.table} is not installed: ${refusal.reason}`,
        );
      }
      for (const notice of plan.notices) {
        clack.log.warn(`${notice.table} (${notice.resource}): ${notice.message}`);
      }
      for (const adoption of plan.adoptions) {
        clack.log.info(
          `Adopt ${adoption.table}: the table has no owner, and ${declarationLabel(adoption.resource)} manages it. Publication records the deployment as its owner${adoption.replacedComment === null ? '' : ` in place of the comment "${adoption.replacedComment}"`}.`,
        );
      }
      for (const release of plan.releases) {
        clack.log.info(
          `${release.statement.description} once the revision is served: no enabled declaration manages the table. The table and its rows stay.`,
        );
      }
      if (options.detail === 'steps') {
        reportStepsVerbose(plan.tables, plan.async);
        reportRetiringVerbose(retiring);
        return;
      }
      if (options.detail === 'count') {
        for (const message of formatTableChanges(declaredTableChanges(shown), plan.async)) {
          clack.log.step(message);
        }
      }
      logShown(shown, plan.async);
    },
    prune(drops) {
      const shown = tableChanges(drops, []);
      remember(shown);
      if (options.detail === 'steps') {
        reportStepsVerbose(drops);
        return;
      }
      logShown(shown, new Set());
    },
    progress(progress) {
      if (options.detail === 'steps') {
        verboseProgress(progress);
        return;
      }
      const { table, resource } = progressTarget(progress);
      const key = progressKey(table, resource);
      const change = changes.get(key) ?? null;
      const name = declarationKey(resource);
      if (options.detail === 'count') {
        showCountProgress(progress, name);
        return;
      }
      if ('step' in progress) {
        if (!started.has(key)) {
          started.add(key);
          clack.log.step(
            change === null
              ? `Installing ${name} on ${table}`
              : `${VERBS[change.shown].progress} ${change.kind} ${name} on ${table}`,
          );
        }
      } else if ('mutation' in progress) {
        logMutation(key, mutationLine(name, progress.mutation.partsToDo));
      } else if ('waiting' in progress) {
        clack.log.info(waitingLine(name, progress.waiting.untilMs));
      } else {
        const { fromMs, toMs, oldestMs } = progress.chunk;
        clack.log.info(backfilledLine(name, fromMs, toMs, oldestMs));
      }
    },
    finish(succeeded) {
      if (!spinning) {
        return;
      }
      spinning = false;
      if (succeeded) {
        spinner?.stop('Installed the resources');
      } else {
        spinner?.error('Installing the resources failed');
      }
    },
  };

  /** Shows `progress` on the spinner, or logs the start of a backfill wait without one. */
  function showCountProgress(progress: ResourceProgress, name: string): void {
    if ('step' in progress) {
      showOnSpinner(name);
    } else if ('mutation' in progress) {
      showOnSpinner(mutationLine(name, progress.mutation.partsToDo));
    } else if ('waiting' in progress) {
      const line = waitingLine(name, progress.waiting.untilMs);
      if (!showOnSpinner(line)) {
        clack.log.info(line);
      }
    } else {
      const { fromMs, toMs, oldestMs } = progress.chunk;
      showOnSpinner(backfilledLine(name, fromMs, toMs, oldestMs));
    }
  }
}

/** Captures the resource effects shown for approval, excluding execution-time ledger timestamps. */
export function resourceReviewKey(
  plan: Pick<DeploymentResourcePlan, 'tables' | 'async'>,
  retiring: readonly RetiringObject[],
): string {
  return JSON.stringify({
    tables: plan.tables
      .map(({ table, steps }) => ({
        table,
        steps: steps.map((step) => ({
          resource: step.resource,
          ...summarizeStep(step),
          ...('metadata' in step ? { sql: step.metadata.sql } : {}),
          ...('mutation' in step ? { sql: step.mutation.sql } : {}),
          ...('swap' in step ? { sql: step.swap.sql } : {}),
        })),
      }))
      .filter(({ steps }) => steps.length > 0)
      .sort((a, b) => a.table.localeCompare(b.table)),
    async: [...plan.async].sort(),
    retiring: retiring.map((object) => JSON.stringify(object)).sort(),
  });
}

/** The title shown while resources are installing. */
const INSTALLING = 'Installing the resources';

function mutationLine(name: string, partsToDo: number): string {
  return `${name}: ClickHouse is writing existing parts, ${counted(partsToDo, 'part')} left`;
}

function waitingLine(name: string, untilMs: number): string {
  return `${name}: the backfill starts at ${time(untilMs)}`;
}

function backfilledLine(name: string, fromMs: number, toMs: number, oldestMs: number): string {
  return `${name}: backfilled ${time(fromMs)} to ${time(toMs)}${fromMs <= oldestMs ? ', complete' : ''}`;
}

/** How a change is shown: a create whose declaration retires an object of the same kind is a replacement. */
type ShownChangeKind = ResourceChangeKind | 'replace';

interface ShownChange extends ResourceChange {
  shown: ShownChangeKind;
  /** For a declared table: the description of each statement that creates or changes it. */
  details: readonly string[];
}

/** The changes of one table, and the retiring objects on it that no change replaces. */
interface TableChanges {
  table: string;
  changes: readonly ShownChange[];
  retirements: readonly RetiredObject[];
}

/** The verb of each change in a plan line and in a progress line. */
const VERBS: Record<ShownChangeKind, { plan: string; progress: string }> = {
  create: { plan: 'Create', progress: 'Creating' },
  replace: { plan: 'Replace', progress: 'Replacing' },
  resume: { plan: 'Resume', progress: 'Resuming' },
  reinstate: { plan: 'Reinstate', progress: 'Reinstating' },
  update: { plan: 'Update', progress: 'Updating' },
  remove: { plan: 'Remove', progress: 'Removing' },
};

/**
 * Returns the changes and retiring objects of each table, sorted by table. A
 * created object whose declaration also retires an object of the same kind on
 * the table is shown as a replacement, and that retiring object is left out.
 */
function tableChanges(
  tables: readonly TableResourcePlan[],
  retiring: readonly RetiringObject[],
): TableChanges[] {
  const retired = retiring.map(retiredObject);
  const names = [
    ...new Set([...tables.map(({ table }) => table), ...retired.map(({ table }) => table)]),
  ].sort();
  return names.map((table) => {
    const onTable = retired.filter((object) => object.table === table);
    const replaced = new Set<RetiredObject>();
    const planned = tables.find((candidate) => candidate.table === table);
    const changes = (planned?.changes ?? []).map((change): ShownChange => {
      const details =
        change.kind === 'table'
          ? (planned?.steps ?? [])
              .filter((step) => step.resource === change.resource)
              .map((step) => summarizeStep(step).description)
          : [];
      const previous =
        change.change === 'create'
          ? onTable.find(
              (object) =>
                object.declaration === change.resource &&
                object.kind === change.kind &&
                !replaced.has(object),
            )
          : undefined;
      if (previous === undefined) {
        return { ...change, shown: change.change, details };
      }
      replaced.add(previous);
      return { ...change, shown: 'replace', details };
    });
    return { table, changes, retirements: onTable.filter((object) => !replaced.has(object)) };
  });
}

/** The changes of `tables` that create or change a declared table, without the retiring objects. */
function declaredTableChanges(tables: readonly TableChanges[]): TableChanges[] {
  return tables.map(({ table, changes }) => ({
    table,
    changes: changes.filter(({ kind }) => kind === 'table'),
    retirements: [],
  }));
}

/**
 * Returns one message per table that has changes: the table, then one line
 * per changed or retiring object, named by its declaration. The statements
 * that create or change a declared table follow its line.
 */
function formatTableChanges(tables: readonly TableChanges[], async: ReadonlySet<string>): string[] {
  return tables.flatMap(({ table, changes, retirements }) => {
    const lines = [
      ...changes.map((change) => {
        const name =
          change.change === 'remove'
            ? `${change.name} (${declarationLabel(change.resource)})`
            : declarationLabel(change.resource);
        const after = async.has(change.resource) ? ', continues after the publication' : '';
        return [
          `  ${VERBS[change.shown].plan} ${change.kind} ${name}${after}`,
          ...change.details.map((detail) => `    ${detail}`),
        ].join('\n');
      }),
      ...retirements.map(
        (object) =>
          `  Retire ${object.kind} ${object.declaration === null ? object.name : `${object.name} (${declarationLabel(object.declaration)})`}: no declaration names it${object.kind === 'rollup' ? '' : '. Prune drops it after 7 days'}`,
      ),
    ];
    return lines.length === 0 ? [] : [`${table}\n${lines.join('\n')}`];
  });
}

/** Logs {@link formatChangeCount} of `tables`. */
function logChangeCount(tables: readonly TableChanges[]): void {
  const message = formatChangeCount(tables);
  if (message !== null) {
    clack.log.step(message);
  }
}

/**
 * Returns the tables with changes and retirements, with object counts by kind
 * and verb, e.g. `Resources on default.otel_logs and
 * default.otel_traces: create 28 columns, 3 projections and 1 rollup`.
 * Returns `null` when no table has a change or a retiring object.
 */
function formatChangeCount(tables: readonly TableChanges[]): string | null {
  const counts = new Map<string, Map<ResourceChange['kind'], number>>();
  const add = (verb: string, kind: ResourceChange['kind']) => {
    const kinds = counts.get(verb) ?? new Map<ResourceChange['kind'], number>();
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    counts.set(verb, kinds);
  };
  const changed: string[] = [];
  for (const { table, changes, retirements } of tables) {
    if (changes.length === 0 && retirements.length === 0) {
      continue;
    }
    changed.push(table);
    for (const change of changes) {
      add(VERBS[change.shown].plan.toLowerCase(), change.kind);
    }
    for (const object of retirements) {
      add('retire', object.kind);
    }
  }
  if (changed.length === 0) {
    return null;
  }
  const verbs = [...counts].map(
    ([verb, kinds]) =>
      `${verb} ${joinList([...kinds].map(([kind, count]) => counted(count, kind, kind === 'index' ? 'indexes' : undefined)))}`,
  );
  return `Resources on ${joinList(changed)}: ${verbs.join('; ')}`;
}

/** Joins `items` as `a`, `a and b`, or `a, b and c`. */
function joinList(items: readonly string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Returns one message per table that {@link resourceReport} prints for `plan` and `retiring`. */
export function describePlan(
  plan: Pick<DeploymentResourcePlan, 'tables' | 'async'>,
  retiring: readonly RetiringObject[],
): string[] {
  return formatTableChanges(tableChanges(plan.tables, retiring), plan.async);
}

interface RetiredObject {
  table: string;
  kind: ResourceChange['kind'];
  name: string;
  declaration: string | null;
}

function retiredObject(object: RetiringObject): RetiredObject {
  if ('rollup' in object) {
    return { ...object.rollup, kind: 'rollup' };
  }
  const { table, kind, name, declaration } = object.accelerator;
  return { table, kind, name, declaration };
}

/**
 * The name a declaration `<path>#<key>` is shown under: its key, followed by
 * the file in parentheses. A value without `#`, such as a table, is returned unchanged.
 */
export function declarationLabel(resource: string): string {
  const ref = parseEntryRef(resource);
  return ref === null ? resource : `${ref.name} (${ref.path})`;
}

/** The key of a declaration `<path>#<key>`, or the value unchanged when it has no `#`. */
function declarationKey(resource: string): string {
  return parseEntryRef(resource)?.name ?? resource;
}

function progressTarget(progress: ResourceProgress): { table: string; resource: string } {
  if ('step' in progress) {
    return progress.step;
  }
  if ('mutation' in progress) {
    return progress.mutation;
  }
  if ('waiting' in progress) {
    return progress.waiting;
  }
  return progress.chunk;
}

function progressKey(table: string, resource: string): string {
  return `${table}\u0000${resource}`;
}

function time(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** Returns a function that logs a mutation's progress line when it differs from the last one for its key. */
function mutationLogger(): (key: string, line: string) => void {
  const last = new Map<string, string>();
  return (key, line) => {
    if (last.get(key) !== line) {
      last.set(key, line);
      clack.log.info(line);
    }
  };
}

/** Logs the steps of each table that has any, with their descriptions. */
function reportStepsVerbose(
  tables: readonly TableResourcePlan[],
  async: ReadonlySet<string> = new Set(),
): void {
  for (const { table, steps } of tables) {
    if (steps.length === 0) {
      continue;
    }
    const lines = steps.map((step) => {
      const { kind, description } = summarizeStep(step);
      return `  ${kind.padEnd(8)}  ${description}${async.has(step.resource) ? ' (async)' : ''}`;
    });
    clack.log.step(`${table}: ${counted(steps.length, 'step')}\n${lines.join('\n')}`);
  }
}

/** Logs the physical names of the objects a plan retires. */
function reportRetiringVerbose(retiring: readonly RetiringObject[]): void {
  const rollups = retiring.flatMap((object) => ('rollup' in object ? [object.rollup.name] : []));
  const accelerators = retiring.flatMap((object) =>
    'accelerator' in object
      ? [`${object.accelerator.kind} ${object.accelerator.name} of ${object.accelerator.table}`]
      : [],
  );
  if (rollups.length > 0) {
    clack.log.info(
      `Retires ${rollups.length} rollup(s) no declaration names:\n${rollups.map((object) => `  ${object}`).join('\n')}`,
    );
  }
  if (accelerators.length > 0) {
    clack.log.info(
      `Retires ${accelerators.length} column(s), index(es) or projection(s) no declaration names, kept for 7 days:\n${accelerators.map((object) => `  ${object}`).join('\n')}`,
    );
  }
}

/** Logs rollup state, covered ranges, retirement times, and installed accelerators. */
export function reportLedgers(listings: readonly LedgerListing[]): void {
  if (
    listings.every((listing) => listing.rollups.length === 0 && listing.accelerators.length === 0)
  ) {
    clack.log.info('No rollup, column, index or projection is installed.');
    return;
  }
  const time = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString());
  for (const { table, rollups, accelerators } of listings) {
    const installed = accelerators.map((recorded) => {
      const { kind, fields: accelerator } = acceleratorFields(recorded);
      return [
        `  ${kind} ${accelerator.name}  ${accelerator.retiredAtMs === null ? 'installed' : 'retired'}`,
        `    declaration ${accelerator.declaration}, installed ${time(accelerator.createdAtMs)}, materialized ${time(accelerator.materializedAtMs)}`,
        ...(accelerator.retiredAtMs === null
          ? []
          : [
              `    retired ${time(accelerator.retiredAtMs)}, kept until ${time(accelerator.retainUntilMs)}`,
            ]),
      ].join('\n');
    });
    const lines = rollups.map((entry) =>
      [
        `  ${entry.name}  ${entry.state}`,
        `    declaration ${entry.declaration}, source ${entry.source}, stable view ${entry.shape.stable}`,
        `    cutover ${time(entry.cutoverMs)}, backfilled from ${time(entry.covered?.fromMs ?? null)}, ready ${time(entry.readyAtMs)}`,
        ...(entry.state === 'retired'
          ? [`    retired ${time(entry.retiredAtMs)}, kept until ${time(entry.retainUntilMs)}`]
          : []),
      ].join('\n'),
    );
    clack.log.message(`${table}\n${[...lines, ...installed].join('\n')}`);
  }
}

/**
 * A progress listener that logs each step as it starts, a mutation's
 * remaining parts when they change, the wait for a backfill's end, and each
 * backfilled chunk, with physical object names.
 */
function verboseProgressReporter(
  logMutation: (key: string, line: string) => void,
): (progress: ResourceProgress) => void {
  return (progress) => {
    if ('step' in progress) {
      clack.log.step(`${progress.step.table}: ${progress.step.description}`);
    } else if ('mutation' in progress) {
      const { table, resource, pending, partsToDo } = progress.mutation;
      logMutation(
        progressKey(table, resource),
        `${table}: waiting for ${pending} mutation(s), ${partsToDo} part(s) left`,
      );
    } else if ('waiting' in progress) {
      clack.log.info(
        `${progress.waiting.table}: the backfill of "${progress.waiting.resource}" starts at ${time(progress.waiting.untilMs)}`,
      );
    } else {
      const { table, fromMs, toMs, oldestMs } = progress.chunk;
      clack.log.info(
        `${table}: backfilled ${time(fromMs)} to ${time(toMs)}${fromMs <= oldestMs ? ', complete' : ''}`,
      );
    }
  };
}
