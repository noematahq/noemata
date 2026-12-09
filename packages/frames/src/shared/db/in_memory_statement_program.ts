import {
  describeInMemoryPlanProjection,
  type InMemoryPlanProjection,
} from '@noemata/sql/plan/in_memory_plan_projection.ts';
import type {
  InMemoryTypeRules,
  InMemoryTypeRulesByDialect,
} from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { InMemorySchemaReads } from '@noemata/sql/plan/in_memory_input_columns.ts';
import type { InMemoryTypingReads } from '@noemata/sql/plan/in_memory_typing_reads.ts';
import type {
  InMemoryLiteral,
  InMemoryQueryPlan,
  InMemorySchema,
  QueryPlanRemote,
} from '@noemata/sql/plan/query_plan.ts';
import {
  inMemoryExecutionRefusal,
  inMemoryInputReads,
  inMemoryStatementInputs,
  specializeInMemoryPlan,
} from '@noemata/sql/plan/specialize_in_memory_plan.ts';
import type { UntypedStatementPlan } from '@noemata/sql/plan/untyped_plan.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { ParameterReads } from '@noemata/sql/engine/parameter_reads.ts';
import type { InMemoryStatement } from '@noemata/sql/plan/in_memory_statement.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import { equalInMemorySchemas } from '@noemata/table/in_memory_schema.ts';
import type { Table } from '@noemata/table/table.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';
import { projectExternalColumns, projectInMemoryColumns } from './project_in_memory_columns.ts';

/** An executor's refusal of an execution, which runs the statement in the database. */
export interface InMemoryExecutionRefusal {
  refused: QueryPlanRemote;
}

/** The result of an in-memory execution: the result table, or the executor's refusal. */
export type InMemoryRunResult = Table | InMemoryExecutionRefusal;

/** Whether `result` is an executor's refusal rather than a result table. */
export function isInMemoryRefusal(result: InMemoryRunResult): result is InMemoryExecutionRefusal {
  return 'refused' in result;
}

/**
 * Runs one execution of the statement plan `statement` over `tables`, which
 * hold every input the plan reads, with `parameters`, or returns the
 * executor's refusal. The plan is typed through the type rules of the
 * dialect it names against the inputs' schemas, bound to their columns and
 * compiled for this execution; the typing reuses the typed code that each
 * fragment program of the plan keeps.
 */
export function runInMemoryStatement(
  statement: UntypedStatementPlan,
  tables: ReadonlyMap<string, Table>,
  parameters: readonly InMemoryLiteral[],
  rules: InMemoryTypeRulesByDialect,
): InMemoryRunResult {
  const refusal = inMemoryExecutionRefusal(statement, parameters);
  if (refusal !== null) {
    return { refused: refusal };
  }
  const schemas = new Map<string, InMemorySchema>();
  for (const name of inMemoryStatementInputs(statement)) {
    const table = tables.get(name);
    if (table !== undefined) {
      schemas.set(name, table.getSchema());
    }
  }
  const specialized = specializeInMemoryPlan(
    statement,
    schemas,
    dialectRules(rules, statement.dialect),
    parameters,
  );
  if ('remote' in specialized) {
    return { refused: specialized.remote };
  }
  const plan = specialized.in_memory;
  return runCompiled(
    plan,
    describeInMemoryPlanProjection(plan),
    new InMemoryPlanProgram(),
    tables,
    parameters,
  );
}

function dialectRules(rules: InMemoryTypeRulesByDialect, dialect: SQLDialect): InMemoryTypeRules {
  const found = rules[dialect];
  if (found === undefined) {
    throw new WorkerPoolError(`No in-memory type rules for the ${dialect} dialect`);
  }
  return found;
}

/**
 * The executor's program of a bound plan, which runs without typing and
 * keeps its compiled closures for the plan's executions. The plan's builder
 * bound the plan, or a kept planning specialized it (`KeptPlanning`).
 */
export class InMemoryBoundProgram {
  readonly #plan: InMemoryQueryPlan<number>;
  /** The plan's column-only steps, which run without closures; `null` for any other plan. */
  readonly #projection: InMemoryPlanProjection | null;
  readonly #program = new InMemoryPlanProgram();

  constructor(plan: InMemoryQueryPlan<number>) {
    this.#plan = plan;
    this.#projection = describeInMemoryPlanProjection(plan);
  }

  /** Runs the plan over `tables`, which hold every input the plan reads, with `parameters`. */
  run(tables: ReadonlyMap<string, Table>, parameters: readonly InMemoryLiteral[]): Table {
    return runCompiled(this.#plan, this.#projection, this.#program, tables, parameters);
  }
}

function runCompiled(
  plan: InMemoryQueryPlan<number>,
  projection: InMemoryPlanProjection | null,
  program: InMemoryPlanProgram,
  tables: ReadonlyMap<string, Table>,
  parameters: readonly InMemoryLiteral[],
): Table {
  if (projection !== null) {
    const { source } = projection;
    const input = tables.get(source.name);
    if (input === undefined) {
      throw new WorkerPoolError(`Missing SQL input table: ${source.name}`);
    }
    let table = projectExternalColumns(input, source, program);
    for (const step of projection.steps) {
      table = projectInMemoryColumns(table, step.columns, program);
    }
    return table;
  }
  return executeInMemoryPlan(plan, tables, { parameters, program });
}

/**
 * The plannings that an engine keeps for one kept statement: one entry for
 * each planning of the statement's AST, with the untyped plan or the
 * planner's refusal. It is a cache.
 *
 * - Owner: the entry of the statement's root fragment in the engine's
 *   `FragmentPrograms`, so the plannings go when the root's region is
 *   disposed or its chunk is freed, with the fragment programs of the root's
 *   chunk.
 * - Key: the settings object, which the dialect keeps one of for each
 *   distinct combination of settings, and the reads of a planning
 *   (`ParameterReads`): an execution uses a planning whose reads read its
 *   parameter values the same way.
 * - Bound: one planning for each combination of settings and read outcomes
 *   that an execution met. A read outcome is whether a value is present,
 *   whether it is a row count, whether it is text, and the type of a typed
 *   hole; a number whose value gives its type plans as an untyped hole, so
 *   numbers of different types share a planning. No entry holds a parameter
 *   value.
 *
 * An execution of a kept planning runs the specialized plan that the
 * planning caches for the execution's input schemas ({@link KeptPlanning.run}).
 */
export class KeptStatementPlans {
  readonly #plannings: KeptPlanning[] = [];

  /** The planning of an execution under `settings` with `values`, and its execution parameters, or `undefined`. */
  find(
    settings: unknown,
    values: readonly unknown[],
  ): { planning: KeptPlanning; parameters: InMemoryLiteral[] } | undefined {
    for (const planning of this.#plannings) {
      if (planning.settings === settings) {
        const parameters = planning.reads.replay(values);
        if (parameters !== null) {
          return { planning, parameters };
        }
      }
    }
    return undefined;
  }

  add(planning: KeptPlanning): void {
    this.#plannings.push(planning);
  }
}

/** One planning of a statement's AST and its outcome: the untyped plan, or the planner's refusal. */
export class KeptPlanning {
  readonly settings: unknown;
  readonly reads: ParameterReads;
  readonly outcome: InMemoryStatement | InMemoryExecutionRefusal;
  /**
   * The cache of the planning's specialized plans: the typed, pruned and
   * bound plan for one combination of input schemas, with the program that
   * keeps its compiled closures.
   *
   * - Owner: this planning, which `KeptStatementPlans` keeps, so the cache
   *   goes with the planning when the statement root's region is disposed or
   *   its chunk is freed. A planning that is not kept runs through
   *   {@link runInMemoryStatement} and fills no entry.
   * - Key: what the typing and the pruning of the plan read of the
   *   `InMemorySchema` of each input (`InMemorySchemaReads`), in the order
   *   of `InMemoryStatement.inputs`. A plan that names columns reads their
   *   presence, type, orderability and opaque type ID, so a schema that
   *   differs in another column has the same key. A join reads these
   *   properties of each column that the statement names. A `*` over an
   *   input reads the input's whole schema with its column order
   *   (`statementInputColumns`). An execution compares the schema
   *   objects by identity first, because `inMemorySchemaOf` returns one
   *   object for equal field lists; it returns new objects after it resets
   *   its table of schemas and for every table with a dictionary of lists.
   *   An entry found by its reads binds its plan to the column positions of
   *   the execution's schemas and keeps the schema objects for the next
   *   identity comparison. An execution uses the entry of its input schemas
   *   when its parameters match what the entry's typing read from parameter
   *   values (`InMemoryTypingReads`); otherwise its specialized plan
   *   replaces the entry. A refusal of the typer replaces nothing.
   * - Bound: one entry for each combination of distinct schema reads that
   *   the planning's executions supplied. An entry holds the bound plan and
   *   its program, which keep no table, column or row value after an
   *   execution, and the parameter values that a type rule read as options.
   */
  readonly #planCache: CachedSpecializedPlan[] = [];

  constructor(
    settings: unknown,
    reads: ParameterReads,
    outcome: InMemoryStatement | InMemoryExecutionRefusal,
  ) {
    this.settings = settings;
    this.reads = reads;
    this.outcome = outcome;
  }

  /**
   * Runs one execution of the kept planning over `tables` with `parameters`,
   * or returns the refusal of the planner, of a missing input or of the
   * executor; the result equals that of {@link runInMemoryStatement}. The
   * execution runs the planning's cached specialized plan for its input
   * schemas, or types the plan through `rules` and caches the result.
   */
  run(
    tables: ReadonlyMap<string, Table>,
    parameters: readonly InMemoryLiteral[],
    rules: InMemoryTypeRulesByDialect,
  ): InMemoryRunResult {
    const { outcome } = this;
    if ('refused' in outcome) {
      return { refused: outcome.refused };
    }
    const { inputs, plan } = outcome;
    const schemas: InMemorySchema[] = new Array(inputs.length);
    for (let index = 0; index < inputs.length; index++) {
      const table = tables.get(inputs[index]!);
      if (table === undefined) {
        return notExternalTable(inputs[index]!);
      }
      schemas[index] = table.getSchema();
    }
    const refusal = inMemoryExecutionRefusal(plan, parameters);
    if (refusal !== null) {
      return { refused: refusal };
    }
    const cache = this.#planCache;
    let at = 0;
    while (at < cache.length && !cache[at]!.reads(schemas)) {
      at++;
    }
    if (at === cache.length) {
      at = 0;
      while (at < cache.length && !cache[at]!.adopts(schemas)) {
        at++;
      }
    }
    const found = cache[at];
    if (found !== undefined && found.typing.matches(parameters)) {
      nodeAccounting?.engine?.recordPlanCache(true);
      return found.run(tables, parameters);
    }
    const named = new Map<string, InMemorySchema>();
    for (let index = 0; index < inputs.length; index++) {
      named.set(inputs[index]!, schemas[index]!);
    }
    const specialized = specializeInMemoryPlan(
      plan,
      named,
      dialectRules(rules, plan.dialect),
      parameters,
    );
    if ('remote' in specialized) {
      return { refused: specialized.remote };
    }
    const created = new CachedSpecializedPlan(
      specialized.in_memory,
      schemas,
      inputs.map((name) => inMemoryInputReads(specialized.inputs, name)),
      specialized.reads,
    );
    cache[at] = created;
    nodeAccounting?.engine?.recordPlanCache(false);
    return created.run(tables, parameters);
  }
}

/** The refusal of a statement that reads the table `name`, which has no inline input. */
export function notExternalTable(name: string): InMemoryExecutionRefusal {
  return {
    refused: {
      keyword: 'not_external_table',
      reason: `table "${name}" is not an external in-memory table`,
      refusals: [],
    },
  };
}

/** An entry of a kept planning's plan cache: the plan specialized for one combination of input schemas, with its program. */
class CachedSpecializedPlan extends InMemoryBoundProgram {
  /**
   * The schema of each input of the planning's statement that the plan is
   * bound to, in the order of `InMemoryStatement.inputs`.
   */
  #schemas: readonly InMemorySchema[];
  /** What the specialization read of the schema of each input, in the same order. */
  readonly #inputs: readonly InMemorySchemaReads[];
  /** What the typing of the plan read from the parameter values. */
  readonly typing: InMemoryTypingReads;

  constructor(
    plan: InMemoryQueryPlan<number>,
    schemas: readonly InMemorySchema[],
    inputs: readonly InMemorySchemaReads[],
    typing: InMemoryTypingReads,
  ) {
    super(plan);
    this.#schemas = schemas;
    this.#inputs = inputs;
    this.typing = typing;
  }

  /** Whether the entry reads inputs with the schema objects `schemas`. */
  reads(schemas: readonly InMemorySchema[]): boolean {
    const own = this.#schemas;
    for (let index = 0; index < own.length; index++) {
      if (own[index] !== schemas[index]) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether the entry's plan serves inputs with `schemas`: the
   * specialization read each schema of `schemas` as it read the schema it
   * was given. The entry then binds its plan to the column positions of
   * `schemas` and reads the objects `schemas` ({@link reads}).
   */
  adopts(schemas: readonly InMemorySchema[]): boolean {
    const own = this.#schemas;
    const inputs = this.#inputs;
    for (let index = 0; index < own.length; index++) {
      const schema = schemas[index]!;
      const input = inputs[index]!;
      if (
        own[index] !== schema &&
        !(input.whole === null ? input.matches(schema) : equalInMemorySchemas(input.whole, schema))
      ) {
        return false;
      }
    }
    for (let index = 0; index < own.length; index++) {
      const schema = schemas[index]!;
      // Equal schemas have their columns at the same positions.
      if (own[index] !== schema && inputs[index]!.whole === null) {
        inputs[index]!.bind(schema);
      }
    }
    this.#schemas = schemas;
    return true;
  }
}
