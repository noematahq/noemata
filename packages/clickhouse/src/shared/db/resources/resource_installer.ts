import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { ResourceContext } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import type { ResourceDeclarations } from '@noemata/frames/shared/store/frame_store.ts';
import type { PublishedTable } from '@noemata/frames/shared/db/resources/table_declaration.ts';
import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { discoverClickHouseResources, type CatalogRead } from '../clickhouse_discover.ts';
import { typedDeclarations } from '../typed_declarations.ts';
import {
  clickhouseResourceNames,
  clickhouseResourceSupport,
  acceleratorsQuery,
  droppableAccelerators,
  physicalColumnReads,
  projectionColumnDeclarations,
  planClickHouseResourceRemoval,
  planClickHouseResources,
  type Accelerator,
} from '../clickhouse_resource_plan.ts';
import { dropStatement } from '../rollup/rollup_ddl.ts';
import { clickhouseRollupShapes, ledgerChanges } from '../rollup/rollup_plan.ts';
import {
  leafName,
  rollupObjectsQuery,
  stableViewTargets,
  type RollupObjectRow,
} from '../rollup/stable_views.ts';
import { toSafeIdentifier } from '../../to_safe_identifier.ts';
import {
  planDeclaredTables,
  type DeclaredTablesPlan,
  type ResourceNotice,
  type TableAdoption,
  type TableRelease,
} from '../tables/table_plan.ts';
import {
  definesSchema,
  drainStep,
  summarizeStep,
  type ResourceChange,
  type ResourceGrant,
  type ResourceStep,
} from './resource_steps.ts';
import { assertResourceGrants } from './resource_grants.ts';
import {
  ResourceDeclarationsError,
  ResourceObjectConflictError,
  TableAdoptionRequiredError,
  refusalError,
} from './resource_install_errors.ts';
import {
  databaseOf,
  acceleratorFields,
  ledgerAccelerators,
  ledgerRollups,
  qualifiedTable,
  type LedgerAccelerator,
  type MaterializedResourceBase,
  type LedgerChange,
  type LedgerRollup,
} from './resource_ledger.ts';
import type { ResourceLedgerStore } from './resource_ledger_store.ts';
import type { ResourceSQL } from './resource_sql.ts';
import {
  runResourceSteps,
  type ResourceClock,
  type ResourceProgress,
} from './run_resource_steps.ts';

/** How long a retired rollup's target and materialized view are kept before prune drops them. */
export const RETIRED_RETENTION_MS = 7 * 86_400_000;

/** A resource declaration the database cannot install. */
export interface ResourceRefusal {
  resource: string;
  table: string;
  reason: string;
  /**
   * For a managed `table` entry of a table that another deployment owns:
   * that deployment. `null` for every other refusal.
   */
  ownership: { owner: string } | null;
}

/**
 * The tables without an owner comment that a publication may adopt: every
 * table, or the named tables as `<database>.<name>`.
 */
export type AdoptionApproval = { all: {} } | { tables: ReadonlySet<string> };

/** Approves no adoption. */
export const NO_ADOPTIONS: AdoptionApproval = { tables: new Set() };

/** The steps of one physical table, and the objects they change. */
export interface TableResourcePlan {
  table: string;
  steps: readonly ResourceStep[];
  changes: readonly ResourceChange[];
}

/** Resource installation plan grouped by physical table. */
export interface DeploymentResourcePlan {
  /**
   * The steps of each physical table. The steps of a `table` entry come
   * before those of the `column`, `projection`, and `rollup` entries on the
   * table.
   */
  tables: readonly TableResourcePlan[];
  refusals: readonly ResourceRefusal[];
  /** Differences between `table` entries and the catalog that the plan does not act on. */
  notices: readonly ResourceNotice[];
  /** The tables whose owner comment the deployment clears once the revision is served. */
  releases: readonly TableRelease[];
  /**
   * The tables without an owner comment that the steps of {@link tables}
   * adopt. Installation requires an {@link AdoptionApproval} for each.
   */
  adoptions: readonly TableAdoption[];
  /**
   * Resource names with steps deferred until after publication.
   */
  async: ReadonlySet<string>;
  /** Rollup targets produced by installable declarations. */
  objects: ReadonlySet<string>;
  /** Installable declarations grouped by physical table. */
  declared: ReadonlyMap<string, readonly DeclaredResource[]>;
  /** The view tables and declarations the plan was made from. */
  context: ResourceContext;
}

export interface ResourceInstallerOptions {
  sql: ResourceSQL;
  /** The deployment's resource ledger in the file store. */
  ledger: ResourceLedgerStore;
  /** Deployment database for rollup objects. */
  deployment: string;
  /**
   * The connection's default database. The installer qualifies bare table
   * names with it, so the resources and ledger of one physical table have one
   * name however views spell it.
   */
  database: string;
  logger: Logger;
  /** Clock used for installer timestamps and retention checks. */
  clock: ResourceClock;
  onProgress(progress: ResourceProgress): void;
}

/**
 * Rollup or accelerator scheduled for retirement, with its source table and the
 * declaration the ledger records for it. `declaration` is `null` for an
 * accelerator the ledger does not record.
 */
export type RetiringObject =
  | { rollup: { table: string; name: string; declaration: string } }
  | { accelerator: Accelerator & { table: string; declaration: string | null } };

/** The ledger of one physical table. */
export interface LedgerListing {
  table: string;
  rollups: readonly LedgerRollup[];
  /** `__nm_*` objects recorded as installed by this deployment. */
  accelerators: readonly LedgerAccelerator[];
}

/**
 * Plans, installs, retires, and prunes ClickHouse resources for a deployment.
 */
export class ClickHouseResourceInstaller {
  private readonly options: ResourceInstallerOptions;

  constructor(options: ResourceInstallerOptions) {
    this.options = options;
  }

  /** Returns the deployment whose resources this installer installs. */
  get deployment(): string {
    return this.options.deployment;
  }

  /**
   * Builds an installation plan and reports unsupported declarations. The
   * plan compares each enabled `table` entry with the catalog
   * ({@link planDeclaredTables}). Throws {@link ResourceDeclarationsError} if
   * declarations fail to load or resolve. Throws
   * {@link ResourceObjectConflictError} if a planned rollup object exists
   * without an entry in this deployment's ledger.
   */
  async plan(
    declarations: ResourceDeclarations,
    signal: AbortSignal,
  ): Promise<DeploymentResourcePlan> {
    const failed = [...declarations.errors.values()].flat();
    if (failed.length > 0) {
      throw new ResourceDeclarationsError(failed);
    }
    const all = [...declarations.tables.values()].flat();
    const context: ResourceContext = {
      tables: declarations.views,
      declarations: new Map(all.map((declaration) => [declaration.name, declaration])),
      deployment: this.options.deployment,
    };
    const qualified = [...declarations.tables].map(
      ([authored, list]) => [qualifiedTable(authored, this.options.database), list] as const,
    );
    const [columns, declaredTables] = await Promise.all([
      this.columnNames(
        qualified.map(([table]) => table),
        signal,
      ),
      this.planTables(declarations.tableDeclarations, signal),
    ]);
    // A `column`, `projection`, or `rollup` entry can read a column that the table's steps add.
    const tableSteps = new Map(declaredTables.tables.map((steps) => [steps.table, steps]));
    for (const { table, columns: after } of declaredTables.tables) {
      if (after !== null) {
        columns.set(table, new Set(after.map(({ name }) => name)));
      }
    }
    const unreadable = new Map<string, string>();
    for (const [table, list] of qualified) {
      const present = columns.get(table);
      for (const declaration of list) {
        if (present === undefined) {
          unreadable.set(declaration.name, MISSING_TABLE_REASON);
          continue;
        }
        const missing = [...physicalColumnReads(declaration, context)].filter(
          (name) => !present.has(name),
        );
        if (missing.length > 0) {
          unreadable.set(declaration.name, missingColumnsReason(declaration, context, missing));
        }
      }
    }
    const refused = refusedDeclarations(all, context, unreadable);
    const refusals: ResourceRefusal[] = [...declaredTables.refusals];
    const declared = new Map<string, DeclaredResource[]>();
    for (const [table, list] of qualified) {
      for (const declaration of list) {
        const reason = refused.get(declaration.name);
        if (reason === undefined) {
          declared.set(table, [...(declared.get(table) ?? []), declaration]);
        } else {
          refusals.push({ resource: declaration.name, table, reason, ownership: null });
        }
      }
    }
    // The planner names and defines a stored column by its type.
    const typed = new Map(
      await Promise.all(
        [...declared].map(
          async ([table, list]) =>
            [
              table,
              await typedDeclarations(
                tableSteps.get(table)?.columns ?? table,
                list,
                this.catalogRead(signal),
                context,
              ),
            ] as const,
        ),
      ),
    );
    const nowMs = await this.options.clock.now(signal);
    const planned = await Promise.all(
      [...typed].map(async ([table, list]) => {
        const [installed, present] = await Promise.all([
          this.discover(table, signal),
          this.present(table, signal),
        ]);
        const { stableViews, targetComments, foreign } = await this.rollupObjects(
          list,
          installed,
          context,
          signal,
        );
        return {
          foreign,
          plan: {
            table,
            ...planClickHouseResources(table, list, installed, {
              ...context,
              nowMs,
              deployment: this.options.deployment,
              database: this.options.database,
              stableViews,
              targetComments,
              columnComments: new Map(
                present
                  .filter(({ kind }) => kind === 'column')
                  .map(({ name, comment }) => [name, comment]),
              ),
            }),
          } satisfies TableResourcePlan,
        };
      }),
    );
    const foreign = planned.flatMap(({ foreign }) => foreign);
    if (foreign.length > 0) {
      throw new ResourceObjectConflictError(this.options.deployment, foreign);
    }
    const accelerated = new Set(planned.map(({ plan }) => plan.table));
    const tables: TableResourcePlan[] = [
      ...planned.map(({ plan }): TableResourcePlan => {
        const before = tableSteps.get(plan.table);
        return before === undefined
          ? plan
          : {
              table: plan.table,
              steps: [...before.steps, ...plan.steps],
              changes: [...before.changes, ...plan.changes],
            };
      }),
      ...declaredTables.tables
        .filter(({ table }) => !accelerated.has(table))
        .map(({ table, steps, changes }) => ({ table, steps, changes })),
    ];
    const objects = new Set<string>();
    for (const [name, shape] of clickhouseRollupShapes(context, this.options.deployment)) {
      if ('shape' in shape && !refused.has(name)) {
        objects.add(shape.shape.target);
      }
    }
    return {
      tables,
      refusals,
      notices: declaredTables.notices,
      releases: declaredTables.releases,
      adoptions: declaredTables.adoptions,
      async: asyncDeclarations(all, context),
      objects,
      declared: typed,
      context,
    };
  }

  /**
   * Compares the enabled `table` entries in `declarations` with the catalog.
   * Does not send statements that change tables.
   */
  planTables(
    declarations: readonly PublishedTable[],
    signal: AbortSignal,
  ): Promise<DeclaredTablesPlan> {
    return planDeclaredTables({
      sql: this.options.sql,
      declarations,
      deployment: this.options.deployment,
      database: this.options.database,
      signal,
    });
  }

  /**
   * Rejects a plan that a publication with `approval` can't install. Throws
   * the error of {@link refusalError} for a refused declaration: a
   * `TableOwnershipError` for a managed `table` entry of a table that another
   * deployment owns, and an `UnsupportedResourcesError` for other refusals.
   * Then throws {@link TableAdoptionRequiredError} when `plan` adopts a table
   * that `approval` does not name. A dry run calls this with the approval of
   * the installation it previews.
   */
  assertInstallable(plan: DeploymentResourcePlan, approval: AdoptionApproval): void {
    assertSupported(plan);
    if ('all' in approval) {
      return;
    }
    const unapproved = plan.adoptions
      .map(({ table }) => table)
      .filter((table) => !approval.tables.has(table));
    if (unapproved.length > 0) {
      throw new TableAdoptionRequiredError(this.options.deployment, unapproved);
    }
  }

  /**
   * Rejects unsupported declarations and checks privileges required by the steps in `plan`.
   */
  async assertGrants(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<void> {
    assertSupported(plan);
    const grants: ResourceGrant[] = [
      ...plan.tables.flatMap((table) => table.steps.flatMap((step) => summarizeStep(step).grants)),
      ...plan.releases.flatMap(({ statement }) => statement.grants),
    ];
    await assertResourceGrants(this.options.sql, grants, signal);
  }

  /**
   * Clears the owner comment of each table in `plan.releases`. Call this after
   * the revision is served. Until then, the revision served before it manages
   * those tables.
   */
  release(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<void> {
    return this.runTables(
      plan.releases.map(({ table, statement }) => ({
        table,
        steps: [{ resource: table, metadata: statement }],
      })),
      signal,
    );
  }

  /**
   * Runs resource steps that must finish before publication. Call
   * {@link assertInstallable} first: the steps record the deployment as the
   * owner of each table in `plan.adoptions`.
   */
  async install(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<void> {
    assertSupported(plan);
    await this.ensureDeploymentDatabase(plan, signal);
    await this.runPhase(
      plan,
      (step) => !('swap' in step) && (!plan.async.has(step.resource) || definesSchema(step)),
      signal,
    );
  }

  /** Creates the deployment database when a plan step creates an object in it. */
  private async ensureDeploymentDatabase(
    plan: DeploymentResourcePlan,
    signal: AbortSignal,
  ): Promise<void> {
    const { deployment } = this.options;
    const creates = plan.tables.some((table) =>
      table.steps.some((step) =>
        summarizeStep(step).grants.some((grant) => databaseOf(grant.table) === deployment),
      ),
    );
    if (creates) {
      await this.options.sql.command(
        `CREATE DATABASE IF NOT EXISTS ${toSafeIdentifier(deployment, 'database')}`,
        signal,
      );
    }
  }

  /** Updates stable views for synchronous declarations before publication. */
  activate(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<void> {
    return this.runPhase(plan, (step) => 'swap' in step && !plan.async.has(step.resource), signal);
  }

  /** Runs the mutations, backfills and stable views of async declarations, after the head moved. */
  converge(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<void> {
    return this.runPhase(
      plan,
      (step) => plan.async.has(step.resource) && !definesSchema(step),
      signal,
    );
  }

  /**
   * Returns recorded rollups and accelerators that active declarations no
   * longer use.
   */
  async retiring(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<RetiringObject[]> {
    const listings = await this.ledgers(plan, signal);
    const rollups = listings
      .flatMap(({ table, rollups: recorded }) =>
        recorded
          .filter((entry) => entry.state !== 'retired' && !plan.objects.has(entry.name))
          .map((entry): RetiringObject => ({
            rollup: { table, name: entry.name, declaration: entry.declaration },
          })),
      )
      .sort((a, b) => compare(retiredName(a), retiredName(b)));
    const accelerators = await Promise.all(
      listings
        .map(({ table, accelerators }) => ({ table, recorded: fieldsOf(accelerators) }))
        .filter(({ recorded }) => recorded.some(({ retiredAtMs }) => retiredAtMs === null))
        .map(async ({ table, recorded }) => {
          const [installed, present] = await Promise.all([
            this.discover(table, signal),
            this.present(table, signal),
          ]);
          const active = recorded.filter(({ retiredAtMs }) => retiredAtMs === null);
          return droppableAccelerators(
            installed,
            present,
            this.keep(plan, table, installed, present, active),
          ).map((accelerator): RetiringObject => ({
            accelerator: {
              ...accelerator,
              table,
              declaration:
                active.find(({ name }) => name === accelerator.name)?.declaration ?? null,
            },
          }));
        }),
    );
    return [...rollups, ...accelerators.flat()];
  }

  /** Marks unused objects for removal after the retention period. */
  async retire(
    plan: DeploymentResourcePlan,
    retiring: readonly RetiringObject[],
    signal: AbortSignal,
  ): Promise<void> {
    const nowMs = await this.options.clock.now(signal);
    const listings = await this.ledgers(plan, signal);
    const changes = new Map<string, LedgerChange[]>();
    const add = (table: string, change: LedgerChange) => {
      changes.set(table, [...(changes.get(table) ?? []), change]);
    };
    await Promise.all(
      listings.map(async ({ table, accelerators: listed }) => {
        if (listed.length === 0) {
          return;
        }
        const accelerators = fieldsOf(listed);
        const [installed, present] = await Promise.all([
          this.discover(table, signal),
          this.present(table, signal),
        ]);
        const names = new Set(present.map(({ name }) => name));
        const declared = clickhouseResourceNames(
          plan.declared.get(table) ?? [],
          installed,
          plan.context,
        );
        const retired = accelerators.filter(({ retiredAtMs }) => retiredAtMs !== null);
        const droppable = new Set(
          droppableAccelerators(
            installed,
            present,
            this.keep(plan, table, installed, present, retired),
          ).map(({ name }) => name),
        );
        for (const { name, retiredAtMs } of accelerators) {
          if (!names.has(name) && !declared.has(name)) {
            // The object was dropped outside Noemata, or installation stopped before adding it.
            add(table, { remove: { name } });
          } else if (retiredAtMs !== null && !droppable.has(name)) {
            add(table, { reinstate: { name } });
          }
        }
      }),
    );
    for (const object of retiring) {
      const { table, name } = 'rollup' in object ? object.rollup : object.accelerator;
      add(table, { retire: { name, retainMs: RETIRED_RETENTION_MS } });
    }
    await Promise.all(
      [...changes].map(([table, list]) => this.options.ledger.change(table, list, nowMs, signal)),
    );
  }

  /**
   * Reads ledgers for tables in `plan` and tables with existing ledger files.
   */
  async ledgers(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<LedgerListing[]> {
    const tables = new Set([
      ...plan.declared.keys(),
      ...(await this.options.ledger.tables(signal)),
    ]);
    const sorted = [...tables].sort();
    const ledgers = await this.options.ledger.read(sorted, signal);
    return sorted.map((table, index): LedgerListing => ({
      table,
      rollups: ledgerRollups(ledgers[index]!),
      accelerators: ledgerAccelerators(ledgers[index]!),
    }));
  }

  /** Returns removal steps for retired objects whose retention has expired. Call {@link retire} first. */
  async planPrune(plan: DeploymentResourcePlan, signal: AbortSignal): Promise<TableResourcePlan[]> {
    const listings = await this.ledgers(plan, signal);
    const nowMs = await this.options.clock.now(signal);
    const expiredRollups: LedgerRollup[] = listings.flatMap(({ rollups }) =>
      rollups.filter(
        (entry) =>
          entry.state === 'retired' && entry.retainUntilMs !== null && entry.retainUntilMs <= nowMs,
      ),
    );
    const reads = await Promise.all(
      expiredRollups.map((entry) => this.stableViewReads(entry, signal)),
    );
    const viewDrops = new Map<string, ResourceStep[]>();
    const targetDrops = new Map<string, ResourceStep[]>();
    const add = (steps: Map<string, ResourceStep[]>, table: string, ...added: ResourceStep[]) => {
      steps.set(table, [...(steps.get(table) ?? []), ...added]);
    };
    for (const [i, entry] of expiredRollups.entries()) {
      const resource = entry.declaration;
      if (reads[i]!) {
        add(viewDrops, entry.source, {
          resource,
          metadata: dropStatement(
            'VIEW',
            entry.shape.stable,
            `Drop the stable view ${entry.shape.stable}, which reads the retired ${entry.name}`,
          ),
        });
      }
      // Clear rollup progress before dropping its view so a later publication rebuilds the target if prune fails.
      add(
        viewDrops,
        entry.source,
        {
          resource,
          ledger: ledgerChanges(entry.source, [{ invalidate: { name: entry.name } }]),
        },
        {
          resource,
          metadata: dropStatement(
            'VIEW',
            entry.shape.materializedView,
            `Drop the materialized view ${entry.shape.materializedView} of the retired ${entry.name}`,
          ),
        },
      );
      add(
        targetDrops,
        entry.source,
        {
          resource,
          metadata: dropStatement(
            'TABLE',
            entry.name,
            `Drop the retired rollup table ${entry.name}`,
          ),
        },
        {
          resource,
          ledger: ledgerChanges(entry.source, [{ remove: { name: entry.name } }]),
        },
      );
    }
    // Targets are dropped after the inserts that could still write to them finish.
    const drops = new Map(
      [...viewDrops].map(([table, views]): [string, ResourceStep[]] => [
        table,
        [
          ...views,
          drainStep(
            table,
            `Wait for running inserts to finish before dropping the retired rollup tables of ${table}`,
          ),
          ...(targetDrops.get(table) ?? []),
        ],
      ]),
    );
    const owned = new Map(
      listings.map(({ table, accelerators }) => [table, fieldsOf(accelerators)]),
    );
    const recordedDeclarations = new Map(
      [...owned.values()].flat().map(({ name, declaration }) => [name, declaration]),
    );
    const tables = [
      ...new Set([
        ...drops.keys(),
        ...listings.filter(({ accelerators }) => accelerators.length > 0).map(({ table }) => table),
      ]),
    ].sort();
    return Promise.all(
      tables.map(async (table): Promise<TableResourcePlan> => {
        const [installed, present] = await Promise.all([
          this.discover(table, signal),
          this.present(table, signal),
        ]);
        const expired = (owned.get(table) ?? []).filter(
          ({ retainUntilMs }) => retainUntilMs !== null && retainUntilMs <= nowMs,
        );
        const dropped = droppableAccelerators(
          installed,
          present,
          this.keep(plan, table, installed, present, expired),
        );
        const removal: ResourceStep[] = [
          ...planClickHouseResourceRemoval(table, dropped).map((action): ResourceStep => ({
            ...action,
            resource: table,
          })),
          ...(dropped.length === 0
            ? []
            : [
                {
                  resource: table,
                  ledger: ledgerChanges(
                    table,
                    dropped.map(({ name }) => ({ remove: { name } })),
                  ),
                },
              ]),
        ];
        const changes: ResourceChange[] = [
          ...expiredRollups
            .filter((entry) => entry.source === table)
            .map((entry): ResourceChange => ({
              resource: entry.declaration,
              kind: 'rollup',
              name: entry.name,
              change: 'remove',
            })),
          ...dropped.map(({ kind, name }): ResourceChange => ({
            resource: recordedDeclarations.get(name) ?? table,
            kind,
            name,
            change: 'remove',
          })),
        ];
        return { table, steps: [...(drops.get(table) ?? []), ...removal], changes };
      }),
    );
  }

  /** Runs prune steps from {@link planPrune}. */
  prune(tables: readonly TableResourcePlan[], signal: AbortSignal): Promise<void> {
    return this.runTables(tables, signal);
  }

  private async stableViewReads(entry: LedgerRollup, signal: AbortSignal): Promise<boolean> {
    const database = databaseOf(entry.shape.stable);
    const name =
      database === null ? entry.shape.stable : entry.shape.stable.slice(database.length + 1);
    const target =
      databaseOf(entry.name) === null ? entry.name : entry.name.slice(entry.name.indexOf('.') + 1);
    const [row] = await this.options.sql.query<{ reads: boolean }>(
      `SELECT toBool(count() > 0) AS reads FROM system.tables
WHERE database = ${database === null ? 'currentDatabase()' : '{database:String}'} AND name = {name:String}
  AND position(as_select, {target:String}) > 0`,
      { name, target, ...(database === null ? {} : { database }) },
      signal,
    );
    return row?.reads === true;
  }

  /**
   * Returns catalog data for declared rollups on one table. The result maps
   * existing stable views to their source tables and identifies conflicting
   * targets, materialized views, and stable views owned by another deployment.
   */
  private async rollupObjects(
    declared: readonly DeclaredResource[],
    installed: InstalledResources,
    context: ResourceContext,
    signal: AbortSignal,
  ): Promise<{
    stableViews: ReadonlyMap<string, string>;
    targetComments: ReadonlyMap<string, string>;
    foreign: string[];
  }> {
    const shapes = clickhouseRollupShapes(context, this.options.deployment);
    const rollups = declared.flatMap((declaration) => {
      const result = shapes.get(declaration.name);
      return result !== undefined && 'shape' in result ? [result.shape] : [];
    });
    if (rollups.length === 0) {
      return { stableViews: new Map(), targetComments: new Map(), foreign: [] };
    }
    const recorded = new Set(installed.rollups.map(({ table }) => table));
    const created = rollups.filter(({ target }) => !recorded.has(target));
    const rows = await this.options.sql.query<RollupObjectRow>(
      ...catalogArgs(
        rollupObjectsQuery([
          ...created.flatMap(({ materializedView }) => [materializedView]),
          ...rollups.flatMap(({ target, stable }) => [target, stable]),
        ]),
      ),
      signal,
    );
    const existing = new Set(rows.map(({ database, name }) => `${database}.${name}`));
    const stableViews = stableViewTargets(rows);
    const recordedTargets = new Set([...recorded].map(leafName));
    const foreign = [
      ...created.flatMap(({ target, materializedView }) =>
        [target, materializedView].filter((object) => existing.has(object)),
      ),
      ...rollups
        .filter(({ stable }) => existing.has(stable))
        .filter(({ stable }) => {
          const source = stableViews.get(leafName(stable));
          return source === undefined || !recordedTargets.has(source);
        })
        .map(({ stable }) => stable),
    ];
    const targets = new Set(rollups.map(({ target }) => target));
    const targetComments = new Map(
      rows
        .map((row) => [`${row.database}.${row.name}`, row.comment] as const)
        .filter(([object]) => targets.has(object)),
    );
    return { stableViews, targetComments, foreign: [...new Set(foreign)].sort() };
  }

  /**
   * Returns the `__nm_*` objects on `table` that removal keeps. Keep objects
   * declared in `plan` and present objects that are not removal candidates.
   */
  private keep(
    plan: DeploymentResourcePlan,
    table: string,
    installed: InstalledResources,
    present: readonly Accelerator[],
    candidates: readonly { name: string }[],
  ): ReadonlySet<string> {
    const declared = clickhouseResourceNames(
      plan.declared.get(table) ?? [],
      installed,
      plan.context,
    );
    const removable = new Set(
      candidates.map(({ name }) => name).filter((name) => !declared.has(name)),
    );
    return new Set([
      ...declared,
      ...present.map(({ name }) => name).filter((name) => !removable.has(name)),
    ]);
  }

  /** Returns the column names of each of the qualified `tables`, by table. */
  private async columnNames(
    tables: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, Set<string>>> {
    const rows = await this.options.sql.query<{ qualified: string; name: string }>(
      "SELECT concat(database, '.', table) AS qualified, name FROM system.columns WHERE qualified IN {tables:Array(String)}",
      { tables },
      signal,
    );
    const columns = new Map<string, Set<string>>();
    for (const { qualified, name } of rows) {
      columns.set(qualified, (columns.get(qualified) ?? new Set()).add(name));
    }
    return columns;
  }

  /** Returns catalog-listed `__nm_*` objects on `table`. */
  private present(table: string, signal: AbortSignal): Promise<Accelerator[]> {
    return this.options.sql.query<Accelerator>(
      ...catalogArgs(acceleratorsQuery(table, this.options.database)),
      signal,
    );
  }

  private async discover(table: string, signal: AbortSignal): Promise<InstalledResources> {
    const [installed] = await discoverClickHouseResources({
      tables: [table],
      read: this.catalogRead(signal),
      logger: this.options.logger,
      deployment: this.options.deployment,
      ledger: this.options.ledger,
      signal,
    });
    return installed!;
  }

  private catalogRead(signal: AbortSignal): CatalogRead {
    return <T>(query: { sql: string; parameters?: Record<string, unknown> }) =>
      this.options.sql.query<T>(query.sql, query.parameters ?? {}, signal);
  }

  private runPhase(
    plan: DeploymentResourcePlan,
    selected: (step: ResourceStep) => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    return this.runTables(
      plan.tables.map((table) => ({ table: table.table, steps: table.steps.filter(selected) })),
      signal,
    );
  }

  /**
   * Runs each table's steps in order, the tables in parallel. Every table
   * runs to its end or its first failure; the failures are thrown together.
   */
  private async runTables(
    tables: readonly Pick<TableResourcePlan, 'table' | 'steps'>[],
    signal: AbortSignal,
  ): Promise<void> {
    const results = await Promise.allSettled(
      tables
        .filter((table) => table.steps.length > 0)
        .map((table) =>
          runResourceSteps({
            sql: this.options.sql,
            ledger: this.options.ledger,
            table: table.table,
            steps: table.steps,
            clock: this.options.clock,
            onProgress: this.options.onProgress,
            signal,
          }),
        ),
    );
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `Installing resources failed on ${errors.length} tables`);
    }
  }
}

/** Throws the error of {@link refusalError} when `plan` refuses a declaration. */
function assertSupported(plan: DeploymentResourcePlan): void {
  const error = refusalError(plan.refusals);
  if (error !== null) {
    throw error;
  }
}

/**
 * The refusal reason of a declaration on a table that `system.columns` does
 * not list and no `table` entry creates. The catalog lists only tables the
 * account holds a grant on.
 */
const MISSING_TABLE_REASON = 'the table does not exist, or the account holds no grant on it';

/** Explains which required physical columns are missing from the declaration's table. */
function missingColumnsReason(
  declaration: DeclaredResource,
  context: ResourceContext,
  missing: readonly string[],
): string {
  const scalars = context.tables.get(declaration.table)?.table.scalars;
  return missing
    .map((name) =>
      scalars?.has(name)
        ? `"${name}" is a view scalar of "${declaration.table}" that reads the column "${name}", which the table does not have`
        : `the table has no column "${name}"`,
    )
    .join('; ');
}

/**
 * The refused declaration that keeps `declaration` from installing: the
 * finer rollup a cascading rollup reads, or, for a projection item that reads
 * a stored column, a refused column declaration when every column
 * declaration that can serve the item is refused.
 */
function blockingDeclaration(
  declaration: DeclaredResource,
  context: ResourceContext,
  refused: ReadonlyMap<string, string>,
): string | undefined {
  const { resource } = declaration;
  if ('rollup' in resource) {
    const { finer } = resource.rollup;
    return finer !== undefined && refused.has(finer) ? finer : undefined;
  }
  return projectionColumnDeclarations(declaration, context).find(
    (columns) => columns.length > 0 && columns.every((name) => refused.has(name)),
  )?.[0];
}

/** The reason each refused declaration is refused, including those that name a refused one. */
function refusedDeclarations(
  all: readonly DeclaredResource[],
  context: ResourceContext,
  /**
   * Why a declaration cannot read its table, keyed by declaration name: the
   * table is missing, or it lacks a physical column the declaration reads.
   */
  unreadable: ReadonlyMap<string, string>,
): Map<string, string> {
  const refused = new Map<string, string>();
  for (const declaration of all) {
    const support = clickhouseResourceSupport(declaration, context);
    if (!support.ok) {
      refused.set(declaration.name, support.reason);
      continue;
    }
    const reason = unreadable.get(declaration.name);
    if (reason !== undefined) {
      refused.set(declaration.name, reason);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of all) {
      if (refused.has(declaration.name)) {
        continue;
      }
      const blocked = blockingDeclaration(declaration, context, refused);
      if (blocked !== undefined) {
        refused.set(declaration.name, `it names "${blocked}", which cannot be installed`);
        changed = true;
      }
    }
  }
  return refused;
}

/** The declarations declared `async`, and the rollups that read one, directly or through a cascade. */
function asyncDeclarations(
  all: readonly DeclaredResource[],
  context: ResourceContext,
): Set<string> {
  const found = new Set(all.filter((declaration) => declaration.async).map((d) => d.name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of all) {
      const { resource } = declaration;
      if (
        found.has(declaration.name) ||
        !('rollup' in resource) ||
        resource.rollup.finer === undefined
      ) {
        continue;
      }
      const source = context.declarations.get(resource.rollup.finer);
      if (source !== undefined && found.has(source.name)) {
        found.add(declaration.name);
        changed = true;
      }
    }
  }
  return found;
}

/** A query object as the arguments of {@link ResourceSQL.query} before its signal. */
function catalogArgs(query: QueryObject): [string, Record<string, unknown>] {
  return [query.sql, query.parameters ?? {}];
}

/** The name {@link RetiringObject}s sort by. */
function retiredName(object: RetiringObject): string {
  return 'rollup' in object
    ? object.rollup.name
    : `${object.accelerator.table}#${object.accelerator.name}`;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The fields every accelerator of `accelerators` records. */
function fieldsOf(accelerators: readonly LedgerAccelerator[]): MaterializedResourceBase[] {
  return accelerators.map((accelerator) => acceleratorFields(accelerator).fields);
}
