import { lastValueFrom } from 'rxjs';
import { expect } from 'vitest';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledColumn,
  type InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type {
  ResourceUse,
  RollupEdges,
  RollupRefusalCode,
} from '@noemata/db/resources/resource_use.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import type { CompiledStatement } from '@noemata/frames/shared/db/compile_statement.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { planSQL } from '@noemata/frames/shared/db/engine_plan.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  createFrameFixture,
  type FrameFixtureFile,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { clickhouseColumnType } from '../db/clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../db/clickhouse_table_syntax.ts';
import { projectionItem } from '../db/clickhouse_resource_plan.ts';
import { createClickHouseDriver } from '../db/create_clickhouse_db_runtime.ts';
import { clickhouseViewDialect } from '../db/query_compiler/lower_measures.ts';
import { NO_RESOURCE_LEDGER } from '../db/resources/resource_ledger_store.ts';
import {
  renderRollupBackfill,
  renderRollupMaterializedView,
  renderRollupTarget,
} from '../db/rollup/rollup_ddl.ts';
import { clickhouseRollupShapes } from '../db/rollup/rollup_plan.ts';
import type { ClickHouseRollupShape } from '../db/rollup/rollup_shape.ts';
import { installedRollupOf } from '../db/rollup/installed_rollup.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from './clickhouse_test_view_dialect.ts';
import { createTestConnection, createTestDispatch } from './test_client.ts';

/** The deployment of the differential engines, which the `_deployment_name` scalar reads. */
const DEPLOYMENT = 'noemata';

const logger = new ServerLoggerProvider({ level: 'error' }).get();

/**
 * What a test reads through a {@link RollupDifferential}: the store files, the
 * frame whose view the queries read, the physical source table, and how its
 * rows are inserted around the cutover of the materialized views.
 */
export interface RollupDifferentialSetup {
  client: ClickHouseClientLike;
  /**
   * A frame whose view reads `source`, and a resources file that the frame
   * hosts with the rollup declarations under test.
   */
  files: Record<string, FrameFixtureFile>;
  /** The frame whose view the queries read, such as `views/spans`. */
  frame: string;
  /** The physical table the view reads and the rollups aggregate. */
  source: string;
  /**
   * The instant from which the materialized views fill the rollups; the
   * backfill fills them from `backfillFromMs` to the cutover.
   */
  cutoverMs: number;
  backfillFromMs: number;
  /**
   * Inserts the source rows before the cutover (`before`), once the rollups
   * exist, and from the cutover on (`after`), once their materialized views
   * exist.
   */
  insert(phase: 'before' | 'after'): Promise<void>;
  /**
   * Runs once the targets and materialized views exist, before the rows from
   * the cutover on are inserted, such as to stop merges of the targets.
   */
  created?(targets: readonly string[]): Promise<void>;
  /**
   * The resources file whose enabled rollups are installed; every enabled
   * rollup of the files when omitted, such as for files without pack files.
   */
  resources?: string;
  /** The chDB session of `client`, which the engine's external tables read in; the default session when omitted. */
  sessionId?: string;
  /** The stored columns that discovery reports on `source` to both engines; none when omitted. */
  columns?: readonly InstalledColumn[];
}

/** The rows and SQL of one read, and the resources its plan lists. */
export interface RollupRead {
  sql: string;
  /** The result records, with `bigint` values as numbers. */
  rows: Record<string, unknown>[];
  uses: readonly ResourceUse[];
}

/** A read through the engine that discovers the installed rollups and through one that discovers none. */
export interface RollupComparison {
  routed: RollupRead;
  raw: RollupRead;
}

/**
 * Declared rollups installed on a source table in the test database, with two
 * engines over the frame's view: `routed` discovers the installed rollups as
 * the ledger reports them, and `raw` discovers none, so it reads the source
 * table for every level.
 */
export class RollupDifferential implements AsyncDisposable {
  readonly store: FrameStore;
  /** The shape of each installed rollup, by its declaring variant. */
  readonly shapes: ReadonlyMap<string, ClickHouseRollupShape>;
  /** The rollups the `routed` engine discovers on the source table. */
  readonly installed: readonly InstalledRollup[];
  readonly #client: ClickHouseClientLike;
  readonly #readers: { routed: DifferentialReader; raw: DifferentialReader };
  /**
   * Creates an engine that discovers `rollups` on the source table, and
   * discovers the view of the frame `frame`.
   */
  readonly #discovering: (
    rollups: readonly InstalledRollup[],
    frame: string,
  ) => Promise<DifferentialReader>;
  readonly #frame: string;

  private constructor(
    client: ClickHouseClientLike,
    store: FrameStore,
    shapes: ReadonlyMap<string, ClickHouseRollupShape>,
    installed: readonly InstalledRollup[],
    readers: { routed: DifferentialReader; raw: DifferentialReader },
    discovering: (
      rollups: readonly InstalledRollup[],
      frame: string,
    ) => Promise<DifferentialReader>,
    frame: string,
  ) {
    this.#client = client;
    this.store = store;
    this.shapes = shapes;
    this.installed = installed;
    this.#readers = readers;
    this.#discovering = discovering;
    this.#frame = frame;
  }

  /**
   * Creates the target and materialized view of each enabled rollup that the
   * files declare, finest grain first, inserts the source rows around the
   * cutover, and backfills each target up to the cutover.
   */
  static async create(setup: RollupDifferentialSetup): Promise<RollupDifferential> {
    const { client } = setup;
    const fixture = await createFrameFixture(setup.files);
    const store = fixture.store({
      dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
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
    const shapes = await declaredShapes(store, setup.resources);
    const ordered = [...shapes].sort(([, a], [, b]) => a.grainMs - b.grainMs);
    await setup.insert('before');
    for (const [, shape] of ordered) {
      await client.command({ query: renderRollupTarget(shape).sql });
      await client.command({ query: renderRollupMaterializedView(shape).sql(setup.cutoverMs) });
    }
    await setup.created?.(ordered.map(([, shape]) => shape.target));
    await setup.insert('after');
    // A cascade backfills from its finer rollup, so the finer rollup is filled first.
    for (const [, shape] of ordered) {
      await client.command({
        query: renderRollupBackfill(shape).sql({
          fromMs: setup.backfillFromMs,
          toMs: setup.cutoverMs,
        }),
      });
    }
    const nullable = await nullableColumns(
      client,
      ordered.map(([, shape]) => shape.target),
    );
    const targets = new Map(ordered.map(([, shape]) => [shape.target, shape]));
    const installed = ordered.map(([declaration, shape]) =>
      installedRollupOf(shape, {
        owner: { declaration, frame_id: setup.frame },
        finer: 'rollup' in shape.source ? targets.get(shape.source.rollup.target)! : null,
        // Discovery reports the end of a ready rollup's coverage as unbounded.
        covered: { fromMs: setup.backfillFromMs, toMs: Number.POSITIVE_INFINITY },
        ready: true,
        nullableColumns: nullable.get(shape.target) ?? new Set(),
      }),
    );
    const driver = createClickHouseDriver({
      dispatch: createTestDispatch(client),
      connection: createTestConnection(
        setup.sessionId === undefined ? undefined : { sessionId: setup.sessionId },
      ),
      deployment: DEPLOYMENT,
      ledger: NO_RESOURCE_LEDGER,
      logger,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      querySettings: null,
    });
    const columns = new Map(
      (setup.columns ?? []).map((column) => [
        definitionKey(column.expression, clickhouseDialect),
        column,
      ]),
    );
    const reader = async (
      rollups: readonly InstalledRollup[],
      frame: string,
    ): Promise<DifferentialReader> => {
      const engine = createDBEngine(
        {
          ...driver,
          resources: {
            ...driver.resources,
            discover: async (tables) =>
              tables.map((table) =>
                table === setup.source
                  ? { ...NO_INSTALLED_RESOURCES, rollups, columns }
                  : undefined,
              ),
          },
        },
        { logger, cache: { ttl: 1 } },
      );
      const invocation = await store.resolveResourceInvocation(frame);
      const instance = await engine.discover(
        new ViewInstanceNode(invocation, null, TEST_NODE_HOST),
      );
      return new DifferentialReader(engine, instance);
    };
    const [routed, raw] = await Promise.all([
      reader(installed, setup.frame),
      reader([], setup.frame),
    ]);
    return new RollupDifferential(
      client,
      store,
      shapes,
      installed,
      { routed, raw },
      reader,
      setup.frame,
    );
  }

  /** The routed engine and the instance of the frame's view that it discovered. */
  get routed(): DifferentialReader {
    return this.#readers.routed;
  }

  /** The engine that discovers no rollup and the instance of the frame's view that it discovered. */
  get raw(): DifferentialReader {
    return this.#readers.raw;
  }

  /** The target of the rollup that `declaration` (`<path>#<entry>/<variant>`) installed. */
  target(declaration: string): string {
    const shape = this.shapes.get(declaration);
    if (shape === undefined) {
      throw new Error(`No installed rollup for ${declaration}`);
    }
    return shape.target;
  }

  /**
   * A routed engine whose discovery reports the rollups that `select` returns
   * for the installed ones, such as some of them, or all with another
   * coverage or readiness.
   */
  routedWith(
    select: (installed: readonly InstalledRollup[]) => readonly InstalledRollup[],
  ): Promise<DifferentialReader> {
    return this.#discovering(select(this.installed), this.#frame);
  }

  /**
   * A routed and a raw engine over the view of the frame `frame`, such as
   * another route of the frame pattern that hosts the resources file.
   */
  async readersAt(frame: string): Promise<{ routed: DifferentialReader; raw: DifferentialReader }> {
    const [routed, raw] = await Promise.all([
      this.#discovering(this.installed, frame),
      this.#discovering([], frame),
    ]);
    return { routed, raw };
  }

  /** Reads `query` in `context` through `routed` and through the raw engine. */
  async compare(
    query: QueryNode,
    context: DBQueryContext,
    routed: DifferentialReader = this.#readers.routed,
  ): Promise<RollupComparison> {
    const [read, raw] = await Promise.all([
      routed.read(query, context),
      this.#readers.raw.read(query, context),
    ]);
    return { routed: read, raw };
  }

  /** Drops the materialized views and targets, coarsest first, and disposes the store. */
  async [Symbol.asyncDispose](): Promise<void> {
    const ordered = [...this.shapes.values()].sort((a, b) => b.grainMs - a.grainMs);
    for (const shape of ordered) {
      await this.#client.command({ query: `DROP VIEW IF EXISTS ${shape.materializedView}` });
      await this.#client.command({ query: `DROP TABLE IF EXISTS ${shape.target}` });
    }
    this.store.dispose();
  }
}

/** An engine and a discovered instance of the frame's view. */
export class DifferentialReader {
  readonly engine: DBEngine;
  readonly instance: ViewInstanceNode;

  constructor(engine: DBEngine, instance: ViewInstanceNode) {
    this.engine = engine;
    this.instance = instance;
  }

  /** Compiles, plans and executes `query` in `context`. */
  async read(query: QueryNode, context: DBQueryContext): Promise<RollupRead> {
    const compiled = this.engine.compileStatement(this.instance, query, context);
    const uses = resourceUses(compiled);
    const plan = this.engine.plan(compiled, { closed: true });
    const result = await lastValueFrom(this.engine.execute(plan));
    return {
      sql: planSQL(plan),
      rows: result
        .toRecords()
        .map((record) =>
          Object.fromEntries(
            Object.entries(record).map(([key, value]) => [
              key,
              typeof value === 'bigint' ? Number(value) : value,
            ]),
          ),
        ),
      uses,
    };
  }

  /**
   * Compiles and plans `query` in `context` without executing it, for a
   * statement whose raw read the database rejects.
   */
  compile(query: QueryNode, context: DBQueryContext): Omit<RollupRead, 'rows'> {
    const compiled = this.engine.compileStatement(this.instance, query, context);
    const uses = resourceUses(compiled);
    const plan = this.engine.plan(compiled, { closed: true });
    return { sql: planSQL(plan), uses };
  }
}

/** The resources that the compile of `compiled` read or skipped. */
function resourceUses(compiled: CompiledStatement): readonly ResourceUse[] {
  return compiled.resources.uses;
}

/**
 * What a test expects of a level over installed rollups:
 *
 * - `routes`: `levels` levels of the statement each read a rollup, with raw
 *   rows for the window ends `edges`, and the statement returns the rows of
 *   the raw read.
 * - `routes_some_levels`: at least one level of a statement of several levels
 *   reads a rollup, with any edges.
 * - `reaches_no_rollup`: no level reaches a rollup declaration, so the plan
 *   lists neither a rollup read nor a skipped rollup.
 * - `reads_raw`: no level reads a rollup and the plan lists a skipped rollup
 *   with the refusal `code`, or with any code for `null`. `canonical` marks a
 *   level that the matching of inline expressions (the canonical follow-up)
 *   would route: when that lands, flip the expectation to {@link routes}.
 */
export type RollupIntent =
  | { routes: { edges: RollupEdges; levels: number } }
  | { routes_some_levels: true }
  | { reaches_no_rollup: true }
  | { reads_raw: { code: RollupRefusalCode | null; canonical: boolean } };

/** `levels` levels of the statement each read a rollup, with raw rows for the window ends `edges`. */
export function routes(edges: RollupEdges = 'none', levels = 1): RollupIntent {
  return { routes: { edges, levels } };
}

/** At least one level of a statement of several levels reads a rollup. */
export function routesSomeLevels(): RollupIntent {
  return { routes_some_levels: true };
}

/**
 * The level reads the source table in this build because it reads an
 * expression that no name answers, and reads a rollup once inline
 * expressions are matched by their canonical keys. Search for this function
 * to find every assertion that the canonical follow-up flips to
 * {@link routes}.
 */
export function untilCanonicalKeys(code: RollupRefusalCode = 'inline_expression'): RollupIntent {
  return { reads_raw: { code, canonical: true } };
}

/** No level of the statement reaches a rollup declaration. */
export function reachesNoRollup(): RollupIntent {
  return { reaches_no_rollup: true };
}

/**
 * The level reads the source table, because no installed rollup can answer
 * it. Without `code`, any refusal satisfies the expectation.
 */
export function readsRaw(code: RollupRefusalCode | null = null): RollupIntent {
  return { reads_raw: { code, canonical: false } };
}

/**
 * Asserts `intent` of a comparison: the rows of the routed read equal those
 * of the raw read (after `rows`, which drops or rounds approximate columns),
 * and the routed read reads a target of `differential` as `intent` says.
 */
export function expectRead(
  differential: RollupDifferential,
  intent: RollupIntent,
  { routed, raw }: RollupComparison,
  rows: (rows: Record<string, unknown>[]) => unknown = (same) => same,
): void {
  const targets = differential.installed
    .map((rollup) => rollup.table)
    .filter((table) => routed.sql.includes(table));
  const rollups = routed.uses.flatMap((use) =>
    'rollup' in use ? [{ table: use.rollup.table, edges: use.rollup.edges }] : [],
  );
  if ('routes_some_levels' in intent) {
    expect({ targets: targets.length > 0, rollups: rollups.length > 0 }).toEqual({
      targets: true,
      rollups: true,
    });
  } else if ('routes' in intent) {
    const { edges, levels } = intent.routes;
    // A use names a target the SQL reads, or the table it names.
    const read = rollups.map((use) => ({
      table: targets.includes(use.table) ? 'read' : use.table,
      edges: use.edges,
    }));
    expect(read).toEqual(Array.from({ length: levels }, () => ({ table: 'read', edges })));
    if (edges !== 'none') {
      expect(routed.sql).toContain('UNION ALL');
    }
  } else if ('reaches_no_rollup' in intent) {
    expect({ targets, uses: routed.uses }).toEqual({ targets: [], uses: [] });
  } else {
    const codes = routed.uses.flatMap((use) =>
      'skipped_rollup' in use ? [use.skipped_rollup.code] : [],
    );
    const { code } = intent.reads_raw;
    expect({ targets, rollups, codes }).toEqual({
      targets: [],
      rollups: [],
      codes: expect.arrayContaining([code ?? expect.any(String)]),
    });
  }
  expect(rows(routed.rows)).toEqual(rows(raw.rows));
}

/**
 * The shape of each enabled rollup variant that `store` declares, by its
 * declaration; only those of the resources file `resources` when it is set.
 */
async function declaredShapes(
  store: FrameStore,
  resources: string | undefined,
): Promise<Map<string, ClickHouseRollupShape>> {
  const { tables, views } = await store.resourceDeclarations();
  const declarations = new Map(
    [...tables.values()]
      .flat()
      .filter(
        (declaration) =>
          'rollup' in declaration.resource &&
          (resources === undefined || declaration.name.startsWith(`${resources}#`)),
      )
      .map((declaration) => [declaration.name, declaration]),
  );
  const shapes = new Map<string, ClickHouseRollupShape>();
  // The targets are created in the test connection's database.
  for (const [name, result] of clickhouseRollupShapes(
    { deployment: DEPLOYMENT, tables: views, declarations },
    null,
  )) {
    if ('refused' in result) {
      throw new Error(`${name}: ${result.refused.join('; ')}`);
    }
    shapes.set(name, result.shape);
  }
  return shapes;
}

/** The columns of each of `targets` whose types are `Nullable`, as discovery reads them. */
async function nullableColumns(
  client: ClickHouseClientLike,
  targets: readonly string[],
): Promise<Map<string, Set<string>>> {
  const list = targets.map((target) => `'${target}'`).join(', ');
  const rows = await (
    await client.query({
      query: `SELECT table, name FROM system.columns WHERE database = currentDatabase() AND table IN (${list}) AND type LIKE '%Nullable(%'`,
      format: 'JSONEachRow',
    })
  ).json<{ table: string; name: string }>();
  const columns = new Map<string, Set<string>>();
  for (const { table, name } of rows) {
    const set = columns.get(table) ?? new Set<string>();
    set.add(name);
    columns.set(table, set);
  }
  return columns;
}
