import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import { LevelTableReplacement } from '@noemata/sql/compile/level_table_replacement.ts';
import { ScalarExpressions } from '@noemata/sql/compile/scalar_expressions.ts';
import type { ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { bucketIntervalFrom } from '@noemata/std/timerange/timerange_utils.ts';
import { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import { CompileRoute } from './compile_route.ts';
import type { PlanCompilation } from './plan_compilation.ts';
import type { DBResourceDriver } from './resources/resource_driver.ts';
import { rollupBucketWhere, rollupEdgeRelation } from './resources/rollup_edge_relation.ts';
import {
  answersByName,
  matchRollup,
  RollupLevel,
  type RollupMatch,
  type RollupMatchResult,
} from './resources/rollup_match.ts';
import { rollupVariantIdentifiers } from './resources/rollup_offer.ts';
import { RAW_ROUTE } from './resources/rollup_route.ts';
import type { JoinedRollupVariant, RollupTables } from './resources/rollup_tables.ts';
import { RollupBoundNames, rollupReadBounds } from './rollup_read_bounds.ts';
import { RollupColumnsRefusedError } from './rollup_read_errors.ts';
import { tableSpecs } from './table_specs.ts';
import { effectiveTimerange } from './window_macro.ts';

/** The driver services a routed read builds with. */
export type RollupRoutingDriver = Pick<DBResourceDriver, 'rollupRawRows' | 'rollupInlinePlanner'>;

/**
 * The rollup routing of one compile (`CompileOptions.levelTable`): for each
 * level that reads one view table alone, the rollups that answer the level
 * by name, the route the level's window and bucket interval choose at the
 * compile's time, and the spec of the chosen rollup's read. Each choice, the
 * bounds it binds and the resources it read or skipped are recorded in the
 * compile's {@link PlanCompilation}.
 */
export class RollupRouting {
  readonly #plan: PlanCompilation;
  readonly #rollups: RollupTables;
  readonly #driver: RollupRoutingDriver;
  readonly #dialect: QueryDialect;
  readonly #nowMs: number;
  /** The rollup targets the compile's levels read, whose table facts the compile does not read. */
  readonly targets = new Set<string>();

  constructor(
    plan: PlanCompilation,
    rollups: RollupTables,
    driver: RollupRoutingDriver,
    dialect: QueryDialect,
    nowMs: number,
  ) {
    this.#plan = plan;
    this.#rollups = rollups;
    this.#driver = driver;
    this.#dialect = dialect;
    this.#nowMs = nowMs;
  }

  /**
   * The spec of the rollup read that the level of `read` takes in place of
   * its declared table, with the aggregate scalar of the spec that each
   * inline aggregate call of the level reads as, the dimension that each row
   * expression the match maps reads as, and the `WHERE` conjuncts every
   * stored row holds, or `undefined` for a level that reads the table.
   */
  readonly levelTable = (read: LevelTableRead): LevelTableReplacement | undefined => {
    const plan = this.#plan;
    const relation = plan.view.relations.get(read.alias);
    if (relation === undefined) {
      return undefined;
    }
    const installed = this.#rollups.installed(read.alias, relation, (table) =>
      plan.discovered(table),
    );
    const level = installed === undefined ? undefined : plan.levelOf(read.context);
    if (installed === undefined || level === undefined) {
      return undefined;
    }
    nodeAccounting?.engine?.recordRollupWork('demands');
    const demanded = read.demand();
    const nowMs = this.#nowMs;
    const { declarations } = installed;
    if ('refusal' in demanded) {
      plan.resources.level({
        route: null,
        window: null,
        interval: null,
        nowMs,
        declarations,
        level: { refusal: demanded.refusal },
        results: null,
      });
      return undefined;
    }
    const { shape, context } = level;
    const matching = RollupLevel.of({
      read,
      demand: demanded.demand,
      table: installed.table,
      shape,
      spec: read.spec,
      dialect: this.#dialect,
      build: plan.view.cached,
      unnarrowable: plan.discovered(relation.table)?.body.unnarrowable,
      driver: this.#driver,
    });
    // A declaration whose names cannot answer costs set lookups; `uses` builds its refusal.
    let results: (RollupMatchResult | undefined)[] | null = null;
    let candidates: InstalledRollup[] | undefined;
    let picks: { match: RollupMatch; joined: JoinedRollupVariant }[] | undefined;
    for (let index = 0; index < declarations.length; index++) {
      const declaration = declarations[index]!;
      if (!answersByName(matching, declaration)) {
        continue;
      }
      const result = matchRollup(matching, declaration);
      (results ??= [])[index] = result;
      if ('refusal' in result) {
        continue;
      }
      const { match } = result;
      for (const joined of match.candidates) {
        (candidates ??= []).push(joined.installed);
        (picks ??= []).push({ match, joined });
      }
    }
    const windowed =
      shape.bounded && 'placeholders' in shape.window && relation.timestamp !== undefined;
    const window = windowed ? (effectiveTimerange(context) ?? null) : null;
    const interval = bucketIntervalFrom(context) ?? null;
    if (candidates === undefined || picks === undefined) {
      plan.resources.level({
        route: null,
        window,
        interval,
        nowMs,
        declarations,
        level: { matching },
        results,
      });
      return undefined;
    }
    const route = new CompileRoute(
      read.alias,
      read.context,
      candidates,
      windowed,
      new RollupBoundNames(plan.routes),
    );
    const key = route.choose(context, nowMs);
    plan.route(route);
    plan.resources.level({
      route,
      window,
      interval,
      nowMs,
      declarations,
      level: { matching },
      results,
    });
    if (key === RAW_ROUTE) {
      return undefined;
    }
    plan.resources.replaced(read.alias);
    const pick = picks[route.index]!;
    const edges = route.edges!;
    for (const name of route.names.read(edges)) {
      plan.parameters[name] = route.value(name);
    }
    const spec = this.#spec(read, relation.table, pick.match, pick.joined, route);
    const { inline, replaced } = pick.match;
    return inline.length === 0 && replaced === null
      ? LevelTableReplacement.of(spec)
      : new LevelTableReplacement(
          spec,
          inline.length === 0
            ? LevelTableReplacement.NO_NAMES
            : new Map(inline.map(({ call }) => [call.inline.key, call.name])),
          replaced?.rows ?? LevelTableReplacement.NO_NAMES,
          replaced?.satisfied ?? LevelTableReplacement.NO_KEYS,
          ScalarExpressions.NONE,
        );
  };

  /** The spec of the read of `joined`, a candidate of `match`, by the level of `read` on `route`. */
  #spec(
    read: LevelTableRead,
    source: string,
    match: RollupMatch,
    joined: JoinedRollupVariant,
    route: CompileRoute,
  ): ViewTableSpec {
    const { plan } = match;
    const declared = plan.relation!;
    const { query } = declared.viewRelation.dialect;
    // The names that only stored conjuncts read read the value every stored row holds, and
    // each inline aggregate call reads its states under the name the level reads it by.
    const added = new Map<string, ViewExpressionScalarNode>();
    for (const [name, value] of match.constants) {
      added.set(name, new ViewExpressionScalarNode({ title: name, expression: value }, query));
    }
    for (const { call, reader, renames } of match.inline) {
      added.set(
        call.name,
        new ViewExpressionScalarNode({ title: call.name, expression: reader.read(renames) }, query),
      );
    }
    const relation = added.size === 0 ? declared : declared.extend(added);
    const { installed, variant } = joined;
    const target = installed.table;
    this.targets.add(target);
    const build = this.#plan.view.cached;
    const edges = route.edges!;
    const bounds = rollupReadBounds(build, edges, route.names);
    const shape = this.#plan.levelOf(read.context)!.shape;
    const timed = relation.specs(this.#dialect, tableSpecs).timed(shape.bucketUnit);
    const { physical } = rollupVariantIdentifiers(relation, read.alias, target);
    const base = {
      alias: read.table.alias,
      table: target,
      physical,
      scalars: timed.scalars,
      aggregates: timed.aggregates,
      ...(timed.bucket !== undefined ? { bucket: timed.bucket } : {}),
    };
    if (edges === 'none') {
      return {
        ...base,
        where: rollupBucketWhere(build, plan.bucket, match.where, bounds.covered),
      };
    }
    const columns = plan.columns(match.dimensions, match.measures, match.inlineColumns);
    if ('refused' in columns) {
      throw new RollupColumnsRefusedError(columns.refused);
    }
    return {
      ...base,
      relation: rollupEdgeRelation(build, {
        target,
        bucket: plan.bucket,
        columns: columns.columns,
        where: match.where,
        raw: this.#driver.rollupRawRows(source, installed.definition, variant.grain),
        bounds,
      }),
    };
  }
}
