import type { StatementHole } from '@noemata/sql/composed_statement.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';
import { CompileReads } from './compile_reads.ts';
import type { PlanDriver } from './engine_plan.ts';
import type { ExecutionRegions } from './execution_regions.ts';
import { UNREPORTED } from './plan_demand_reporter.ts';
import type { ViewCompiler } from './view_compiler.ts';

/**
 * A hole that takes its value from the occurrence: from the statement's own
 * parameters (`own`, `DBQueryContext.values`), from the values that the
 * root level binds (`level`, `rootLevelValues`), from the values that the
 * nested levels with a suffix bind (`nested`, `CompileReads.nestedValues`),
 * or from the whole buckets of a route that the occurrence's route choice
 * wrote (`route`, `CompileRoute.bounds`).
 */
export interface OccurrenceHole {
  readonly name: string;
  readonly position: number;
  readonly from: 'own' | 'level' | 'nested' | 'route';
}

const NO_OCCURRENCE_HOLES: readonly OccurrenceHole[] = [];

/**
 * What the prepared statements of one kept statement share
 * (`KeptStatement.value`): the reads of their compile ({@link CompileReads}),
 * the driver, the compiler and the regions that prepared them, the statement's plan ID
 * and result ordering, and the holes that each occurrence fills. A prepared
 * statement whose compile read something else keeps a shape of its own
 * (`PreparedStatement.prepare`).
 */
export class PreparedShape extends CompileReads {
  readonly driver: PlanDriver;
  readonly compiler: ViewCompiler;
  /** The regions of the engine that prepared the statements (`PreparedStatement.text`). */
  readonly regions: ExecutionRegions;
  /** The digest of the statement key (`QueryPlan.id`). */
  readonly id: string;
  /** The order of the result rows (`resultOrdering` of `KeptStatement.source`). */
  readonly ordering: readonly TableOrderKey[];
  /** The holes whose values each occurrence binds again ({@link occurrenceHoles}). */
  readonly occurrenceHoles: readonly OccurrenceHole[];
  /**
   * The `noemata.db.resources` attribute recorded by the compile that created
   * this shape, or `null` when that compile reported no resource uses.
   */
  readonly resourceUses: string | null;
  /**
   * The time, in epoch milliseconds, from which the engine next reports the
   * plan demand record of {@link id} (`PlanDemandReporter.prepared`):
   * `UNREPORTED` before the first report, and `NO_DEMAND_REPORT` for a plan
   * without a record. An instance statement does not serve an occurrence at
   * or after this time (`InstanceStatement.plan`).
   */
  demandReportAt = UNREPORTED;

  constructor(
    reads: CompileReads,
    driver: PlanDriver,
    compiler: ViewCompiler,
    regions: ExecutionRegions,
    id: string,
    ordering: readonly TableOrderKey[],
    holes: readonly OccurrenceHole[],
    resourceUses: string | null,
  ) {
    super(reads.levels, reads.discoveries, reads.routes, reads.own, reads.nested);
    this.driver = driver;
    this.compiler = compiler;
    this.regions = regions;
    this.id = id;
    this.ordering = ordering;
    this.occurrenceHoles = holes;
    this.resourceUses = resourceUses;
  }

  /**
   * The value of the route bound `name` under the bounds the last route
   * choice of the shape's routes wrote, or `undefined` for another name.
   */
  routeValue(name: string): number | undefined {
    for (const route of this.routes) {
      const value = route.value(name);
      if (value !== undefined) {
        return value;
      }
    }
    return undefined;
  }

  /** Copies the bounds of the routes of `reads`, which read what this shape read. */
  adoptBounds(reads: CompileReads): void {
    const { routes } = this;
    for (let index = 0; index < routes.length; index++) {
      routes[index]!.adopt(reads.routes[index]!);
    }
  }

  /**
   * Whether a compile by `compiler` for `driver` that read `reads` and whose
   * occurrences fill `holes` prepares with this shape.
   */
  matches(
    driver: PlanDriver,
    compiler: ViewCompiler,
    reads: CompileReads,
    holes: readonly OccurrenceHole[],
  ): boolean {
    const own = this.occurrenceHoles;
    return (
      driver === this.driver &&
      compiler === this.compiler &&
      this.sameReads(reads) &&
      holes.length === own.length &&
      holes.every(
        ({ name, position, from }, index) =>
          own[index]!.name === name &&
          own[index]!.position === position &&
          own[index]!.from === from,
      )
    );
  }
}

/**
 * The holes of a statement with holes `holes` whose values an occurrence
 * binds: each `lookup` or `text` hole of a name of `rootValues`, the values
 * the root level binds, of a bound of a route of `reads`, of `reads.nested`,
 * the values the nested levels with a suffix bind, or of `own`, the names of
 * the statement's own parameters (`DBQueryContext.values`) whose values the
 * compile bound. A value of the root level replaces an own parameter of its
 * name, as in the compile (`PlanCompilation.parameters`).
 */
export function occurrenceHoles(
  holes: readonly StatementHole[],
  reads: CompileReads,
  own: ReadonlySet<string>,
): readonly OccurrenceHole[] {
  const { rootValues } = reads;
  let list: OccurrenceHole[] | undefined;
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    const name = 'lookup' in hole ? hole.lookup.name : 'text' in hole ? hole.text.name : undefined;
    if (name === undefined) {
      continue;
    }
    const from = rootValues.has(name)
      ? 'level'
      : reads.bindsRoute(name)
        ? 'route'
        : reads.nested.has(name)
          ? 'nested'
          : own.has(name)
            ? 'own'
            : null;
    if (from !== null) {
      (list ??= []).push({ name, position, from });
    }
  }
  return list ?? NO_OCCURRENCE_HOLES;
}
