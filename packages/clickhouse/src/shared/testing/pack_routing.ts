import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import type { ResourceUse, RollupRefusalCode } from '@noemata/db/resources/resource_use.ts';
import {
  detectionGroupNames,
  type ResolvedDetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { LoweredQuery } from '@noemata/frames/shared/blocks/nodes/expressions/query/lower_query_expression.ts';
import { InstalledResourcesNode } from '@noemata/frames/shared/db/resources/installed_resources_node.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  createFrameFixture,
  type FrameFixtureFile,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import { lowerNodeQuery } from '@noemata/frames/shared/testing/node_query_sql.ts';
import { enablingOverrides, packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { hostViewInstance } from '@noemata/frames/shared/testing/workflow_instance.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import {
  burnRateQuery,
  burnRateStatement,
} from '@noemata/frames/shared/workflows/detection/burn_rate_query.ts';
import {
  burnRateEvaluationWindows,
  burnRateLattice,
} from '@noemata/frames/shared/workflows/detection/burn_rate_lattice.ts';
import { resolveBurnRateSLI } from '@noemata/frames/shared/workflows/detection/burn_rate_sli.ts';
import {
  changesGrid,
  changesSeries,
  changesSeriesRun,
  changesSeriesWindow,
} from '@noemata/frames/shared/workflows/detection/changes_evaluation.ts';
import {
  burnRateDetectionNode,
  changesDetectionNode,
  thresholdDetectionNode,
} from '@noemata/frames/shared/workflows/detection/detection_node.ts';
import {
  thresholdEvaluation,
  thresholdItems,
  thresholdLevels,
  thresholdLimit,
} from '@noemata/frames/shared/workflows/detection/threshold_evaluation.ts';
import type { WorkflowEntry } from '@noemata/frames/shared/workflows/workflow_entry.ts';
import { workflowDetectionStep } from '@noemata/frames/shared/workflows/workflow_detection_step.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseColumnType } from '../db/clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../db/clickhouse_table_syntax.ts';
import { projectionItem } from '../db/clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../db/query_compiler/lower_measures.ts';
import { clickhouseRollupShapes } from '../db/rollup/rollup_plan.ts';
import type { ClickHouseRollupShape } from '../db/rollup/rollup_shape.ts';
import { installedRollupOf } from '../db/rollup/installed_rollup.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from './clickhouse_compiler_driver.ts';

const DEPLOYMENT = CLICKHOUSE_COMPILER_DRIVER.deployment;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The end of an aligned occurrence: a whole day, so every grain up to a day divides it. */
export const PACK_OCCURRENCE_END = Date.UTC(2026, 0, 8);
/** The end of an unaligned occurrence, inside a 1m bucket. */
export const PACK_UNALIGNED_END = PACK_OCCURRENCE_END + 17_037;
const build = testInterning.cached;

/** Refusal codes by how close the refused rollup came to answering the level, closest first. */
const CLOSENESS: readonly RollupRefusalCode[] = [
  'window_edges',
  'not_covered',
  'grain',
  'no_window',
  'rollup_filter',
  'measure',
  'dimension',
  'unreadable',
  'inline_expression',
  'not_alone',
];

/**
 * The pack files with every rollup entry enabled, and `files` added. Other
 * kinds stay as the packs ship them: two inline views of one name cannot both
 * be enabled.
 */
export function packFilesWithRollups(
  files: Record<string, FrameFixtureFile> = {},
): Record<string, FrameFixtureFile> {
  const packs = packFiles();
  const rollup = (path: string, name: string) =>
    'rollup' in
    ((JSON.parse(packs[path]!) as { resources: Record<string, object> }).resources[name] ?? {});
  return { ...packs, ...enablingOverrides(packs, rollup), ...files };
}

/**
 * The pack files, with every pack rollup and every rollup of `files` modeled as
 * installed, ready and covering the year before {@link PACK_OCCURRENCE_END},
 * and a ClickHouse compiler whose discovery reports them and whose clock reads
 * an hour after {@link PACK_OCCURRENCE_END}.
 */
export class PackRouting implements Disposable {
  readonly store: FrameStore;
  readonly compiler: ViewCompiler;
  /** The installed rollups by physical table. */
  readonly installed: ReadonlyMap<string, readonly InstalledRollup[]>;
  /** The refusal of each declared rollup variant that installation refuses, by declaration. */
  readonly refused: ReadonlyMap<string, readonly string[]>;
  readonly #instances = new Map<string, Promise<ViewInstanceNode | Error>>();

  private constructor(
    store: FrameStore,
    installed: ReadonlyMap<string, readonly InstalledRollup[]>,
    refused: ReadonlyMap<string, readonly string[]>,
  ) {
    this.store = store;
    this.installed = installed;
    this.refused = refused;
    const discovered = new Map(
      [...installed].map(([table, rollups]) => [
        table,
        new InstalledResourcesNode({ ...NO_INSTALLED_RESOURCES, rollups }),
      ]),
    );
    this.compiler = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, (table) => discovered.get(table), {
      now: () => PACK_OCCURRENCE_END + HOUR,
    });
  }

  /** Loads `files` and models each enabled rollup of the files as installed. */
  static async create(files: Record<string, FrameFixtureFile>): Promise<PackRouting> {
    const fixture = await createFrameFixture(files);
    const store = fixture.store({
      dialect: clickhouseViewDialect,
      resources: {
        deployment: DEPLOYMENT,
        dialect: clickhouseViewDialect,
        supports: () => ({ ok: true }),
        projectionItem,
        columnType: clickhouseColumnType,
        columnCodec: clickhouseColumnCodec,
        indexType: clickhouseIndexType,
      },
    });
    const { tables, views } = await store.resourceDeclarations();
    const declarations = new Map(
      [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
    );
    const shapes = clickhouseRollupShapes(
      { deployment: DEPLOYMENT, tables: views, declarations },
      DEPLOYMENT,
    );
    const targets = new Map<string, ClickHouseRollupShape>();
    const refused = new Map<string, readonly string[]>();
    for (const [name, derived] of shapes) {
      if ('shape' in derived) {
        targets.set(derived.shape.target, derived.shape);
      } else {
        refused.set(name, derived.refused);
      }
    }
    const installed = new Map<string, InstalledRollup[]>();
    for (const [table, declared] of tables) {
      installed.set(
        table,
        declared.flatMap((declaration) => {
          const derived = shapes.get(declaration.name);
          if (derived === undefined || !('shape' in derived)) {
            return [];
          }
          const { shape } = derived;
          return [
            installedRollupOf(shape, {
              owner: { declaration: declaration.name, frame_id: declaration.table.split('#')[0]! },
              finer: 'rollup' in shape.source ? targets.get(shape.source.rollup.target)! : null,
              covered: {
                fromMs: PACK_OCCURRENCE_END - 400 * DAY,
                toMs: Number.POSITIVE_INFINITY,
              },
              ready: true,
              nullableColumns: new Set(),
            }),
          ];
        }),
      );
    }
    return new PackRouting(store, installed, refused);
  }

  /** The instance of the host view of the workflows file `path`, or the error that resolving it raised. */
  host(path: string): Promise<ViewInstanceNode | Error> {
    let instance = this.#instances.get(path);
    if (instance === undefined) {
      instance = hostViewInstance(this.store, path).catch((error: unknown) => error as Error);
      this.#instances.set(path, instance);
    }
    return instance;
  }

  /**
   * The evaluation statement of the detector `entry` for the occurrence
   * ending at `end`, lowered against the instance of its host view, or why it
   * was not lowered.
   */
  async statement(
    entry: WorkflowEntry,
    end: number,
  ): Promise<{ host: ViewInstanceNode; lowered: LoweredQuery } | string> {
    const step = workflowDetectionStep(entry.resolved.source);
    if (step === null) {
      return 'not a detection';
    }
    const host = await this.host(entry.path);
    if (host instanceof Error) {
      return `host: ${host.message.split('\n')[0]}`;
    }
    if ('error' in step) {
      return `detection: ${String(step.error).split('\n')[0]}`;
    }
    if ('perRun' in step.settings) {
      return 'settings read per-run values';
    }
    if ('error' in step.settings) {
      return `settings: ${String(step.settings.error).split('\n')[0]}`;
    }
    try {
      const lowered = evaluation(step.settings.resolved, host, end);
      return typeof lowered === 'string' ? lowered : { host, lowered };
    } catch (error) {
      return `error: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  /**
   * What the evaluation statement of the detector `entry` reads for the
   * occurrence ending at `end` ({@link outcome}), or why it was not compiled.
   */
  async detector(entry: WorkflowEntry, end: number): Promise<string> {
    const statement = await this.statement(entry, end);
    if (typeof statement === 'string') {
      return statement;
    }
    const { host, lowered } = statement;
    try {
      return outcome(
        this.compiler.compileStatement(host, lowered.node, lowered.context).resources.uses,
      );
    } catch (error) {
      return `error: ${(error as Error).message.split('\n')[0]}`;
    }
  }

  [Symbol.dispose](): void {
    this.store.dispose();
  }
}

/**
 * What the levels of one compile read: each rollup read as
 * `read <name> edges <edges>`, or, without one, the refusal of the closest
 * skipped rollup as `<code> <name>: <reason>`, or `no rollup` for levels
 * whose tables reach no installed rollup.
 */
export function outcome(uses: readonly ResourceUse[]): string {
  const name = (rollup: string) =>
    rollup
      .split('.')
      .pop()!
      .replace(/^noemata_rollup_/, '');
  const reads = uses.flatMap((use) =>
    'rollup' in use ? [`read ${name(use.rollup.name)} edges ${use.rollup.edges}`] : [],
  );
  if (reads.length > 0) {
    return [...new Set(reads)].join('; ');
  }
  const skipped = uses.flatMap((use) => ('skipped_rollup' in use ? [use.skipped_rollup] : []));
  if (skipped.length === 0) {
    return 'no rollup';
  }
  const rank = (code: RollupRefusalCode) => {
    const index = CLOSENESS.indexOf(code);
    return index === -1 ? CLOSENESS.length : index;
  };
  const closest = skipped.toSorted((a, b) => rank(a.code) - rank(b.code))[0]!;
  return `${closest.code} ${name(closest.name)}: ${closest.reason}`;
}

/**
 * The evaluation statement of a threshold, changes or burn rate detection,
 * lowered for the occurrence ending at `end`: the threshold reads the hour
 * before `end`, the changes series its grid's window, and the burn rate the
 * windows of its lattice. Another kind returns `kind <kind>`.
 */
function evaluation(
  detection: ResolvedDetectionDefinition,
  instance: ViewInstanceNode,
  end: number,
): LoweredQuery | string {
  const ambient = (timerange: { start: number; end: number }) => ({
    timerange,
    timezone: 'UTC' as const,
    roundTimerange: false,
  });
  if ('threshold' in detection) {
    const input = detection.threshold;
    const node = thresholdDetectionNode(build, input);
    const levels = input.alert === undefined ? null : thresholdLevels(build, input.alert, node);
    const { run } = thresholdEvaluation(
      build,
      node,
      thresholdItems(build, node, [], levels),
      thresholdLimit(build, input),
      clickhouseDialect,
      false,
    );
    return lowerNodeQuery(run, ambient({ start: end - HOUR, end }), clickhouseDialect);
  }
  if ('changes' in detection) {
    const input = detection.changes;
    const node = changesDetectionNode(build, input);
    const occurrence = { start: end - HOUR, end };
    const grid = changesGrid(input, occurrence);
    return lowerNodeQuery(
      changesSeriesRun(
        changesSeries(build, node, node.source.relation(clickhouseDialect, build), false),
        grid,
      ),
      ambient(changesSeriesWindow(occurrence, grid, null)),
      clickhouseDialect,
    );
  }
  if ('burn_rate' in detection) {
    const input = detection.burn_rate;
    const lattice = burnRateLattice(input);
    const windows = burnRateEvaluationWindows(lattice);
    const sli = resolveBurnRateSLI(input, instance.invocation.parameterized.relations);
    return lowerNodeQuery(
      burnRateQuery(
        burnRateStatement(
          build,
          input,
          burnRateDetectionNode(build, input),
          sli,
          lattice,
          windows,
          null,
        ),
        windows,
      ),
      ambient({ start: end - 5 * 60_000, end }),
      clickhouseDialect,
    );
  }
  return `kind ${Object.keys(detection)[0]}`;
}

/** The rollup a detector reads by name, and the resources file that declares it. */
export interface DetectorRollups {
  /** One resources file beside each workflows file, with one rollup entry per detector. */
  files: Record<string, FrameFixtureFile>;
  /** Each surveyed detector, by `<workflows file>#<name>`, with its rollup entry or why it has none. */
  detectors: Map<string, { entry: WorkflowEntry; declared: string | null; skipped: string | null }>;
}

/** The resources file beside each workflows file that declares the rollups of its detectors. */
const DETECTOR_RESOURCES = 'detector_rollups.resources.json';

/**
 * For every detector of the kind `kind` in the packs, a 1m and a 1h rollup
 * of the detector's table whose dimensions are the detector's groups and the
 * table's series identity, whose measure is the detector's value or SLI, and
 * that keeps the rows of the detector's `where`. A detector whose value is
 * not a scalar name of its table gets no rollup.
 */
export async function detectorRollups(kind: 'changes' | 'burn_rate'): Promise<DetectorRollups> {
  using routing = await PackRouting.create(packFiles());
  const { entries } = await routing.store.listWorkflows(undefined, 'all');
  const resources = new Map<string, Record<string, object>>();
  const detectors: DetectorRollups['detectors'] = new Map();
  for (const entry of entries.toSorted((a, b) => a.ref.localeCompare(b.ref))) {
    const step = workflowDetectionStep(entry.resolved.source);
    if (step === null || 'error' in step || !('resolved' in step.settings)) {
      continue;
    }
    const resolved = step.settings.resolved;
    if (!(kind in resolved)) {
      continue;
    }
    const key = `${entry.path}#${entry.name}`;
    const detection =
      'changes' in resolved
        ? resolved.changes
        : 'burn_rate' in resolved
          ? resolved.burn_rate
          : null;
    const host = await routing.host(entry.path);
    if (detection === null || host instanceof Error || typeof detection.from !== 'string') {
      detectors.set(key, { entry, declared: null, skipped: 'evaluated source or host' });
      continue;
    }
    const table = host.invocation.parameterized.relations.get(detection.from);
    const measure = 'sli' in detection ? detection.sli : detection.value;
    if (table === undefined || typeof measure !== 'string' || !table.scalars.has(measure)) {
      detectors.set(key, {
        entry,
        declared: null,
        skipped: `value ${JSON.stringify(measure)} is no scalar name`,
      });
      continue;
    }
    const text = (node: Parameters<typeof clickhouseDialect.render>[0]) =>
      clickhouseDialect.render(node).sql;
    const dimensions = [
      ...new Set([
        ...detectionGroupNames(detection),
        ...(table.timeseries?.identity ?? []).map(text),
        ...(table.timeseries?.accumulationStart === undefined
          ? []
          : [text(table.timeseries.accumulationStart)]),
      ]),
    ];
    const file = `${entry.path.slice(0, entry.path.lastIndexOf('/'))}/${DETECTOR_RESOURCES}`;
    const name = entry.name;
    const declared = resources.get(file) ?? {};
    declared[name] = {
      enabled: true,
      rollup: {
        from: detection.from,
        dimensions,
        measures: [measure],
        ...(typeof detection.where === 'string' && { where: detection.where }),
        variants: { '1m': { grain: '1m' }, '1h': { grain: '1h' } },
      },
    };
    resources.set(file, declared);
    detectors.set(key, { entry, declared: `${file}#${name}`, skipped: null });
  }
  return {
    files: Object.fromEntries(
      [...resources].map(([path, declared]) => [path, { resources: declared } as FrameFixtureFile]),
    ),
    detectors,
  };
}
