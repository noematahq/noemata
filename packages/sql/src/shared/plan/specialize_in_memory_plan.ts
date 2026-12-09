import type { InMemoryTypeRules } from './in_memory_type_rules.ts';
import type { InMemoryTypingReads } from './in_memory_typing_reads.ts';
import { rowCountParameterRefusal } from './in_memory_row_count.ts';
import { InMemoryInputColumns, type InMemorySchemaReads } from './in_memory_input_columns.ts';
import { pruneInMemoryPlan } from './prune_in_memory_plan.ts';
import { statementInputColumns } from './statement_input_columns.ts';
import { typeInMemoryPlan } from './type_in_memory_plan.ts';
import type {
  InMemoryLiteral,
  InMemoryQueryPlan,
  InMemorySchemas,
  QueryPlanRemote,
} from './query_plan.ts';
import { untypedSelect, type UntypedSource, type UntypedStatementPlan } from './untyped_plan.ts';

/**
 * The executor's plan of a statement plan, or the reason the statement runs
 * in the database. A plan comes with what its typing read from the execution
 * parameters' values (`reads`) and what its typing and pruning read of each
 * input's schema (`inputs`).
 */
export type SpecializedInMemoryPlan =
  | {
      in_memory: InMemoryQueryPlan<number>;
      reads: InMemoryTypingReads;
      inputs: ReadonlyMap<string, InMemoryInputColumns>;
    }
  | { remote: QueryPlanRemote };

/** Returns the schema reads recorded for input `name` during specialization. */
export function inMemoryInputReads(
  inputs: ReadonlyMap<string, InMemoryInputColumns>,
  name: string,
): InMemorySchemaReads {
  const input = inputs.get(name);
  if (input === undefined) {
    throw new Error(`The specialized in-memory plan has no input "${name}"`);
  }
  return input.reads();
}

/**
 * The executor's plan of `plan` over input tables with `schemas` and the
 * execution parameters `parameters`: the plan typed through `rules`,
 * narrowed to the columns it reads, with each column reference bound to its
 * position in the operation's input table and each value hole read as its
 * execution parameter. A remote result names the reason the statement must
 * run in the database. The plan serves the executions whose parameters the
 * result's reads match, over inputs whose schemas the result's input reads
 * match; it is never encoded or sent. The typing reads and fills the
 * typed-code cache of each of the plan's fragment programs.
 */
export function specializeInMemoryPlan(
  plan: UntypedStatementPlan,
  schemas: InMemorySchemas,
  rules: InMemoryTypeRules,
  parameters: readonly InMemoryLiteral[],
): SpecializedInMemoryPlan {
  const { named, starred } = statementInputColumns(plan);
  const columns = new Map<string, InMemoryInputColumns>();
  for (const [name, schema] of schemas) {
    columns.set(name, new InMemoryInputColumns(schema, starred.has(name) ? null : named));
  }
  const typed = typeInMemoryPlan(plan, columns, rules, parameters);
  if ('remote' in typed) {
    return { remote: typed.remote };
  }
  const pruned = pruneInMemoryPlan(typed.plan, columns);
  return pruned === null
    ? {
        remote: {
          keyword: 'hidden_column_name',
          reason: 'a source column has the name of a column the in-memory plan computes',
          refusals: [],
        },
      }
    : { in_memory: pruned, reads: typed.reads, inputs: columns };
}

/**
 * The reason an execution of `plan` with `parameters` runs in the database
 * whatever the inputs' schemas are, or `null` when it may run in memory.
 */
export function inMemoryExecutionRefusal(
  plan: UntypedStatementPlan,
  parameters: readonly InMemoryLiteral[],
): QueryPlanRemote | null {
  const refusal = rowCountParameterRefusal(plan.query, parameters);
  return refusal === null ? null : { ...refusal, refusals: [] };
}

/** The names of the external tables `plan` reads, in the order its sources first read them. */
export function inMemoryStatementInputs(plan: UntypedStatementPlan): readonly string[] {
  const names: string[] = [];
  collectInputs(untypedSelect(plan.query).source, names);
  return names;
}

function collectInputs(source: UntypedSource, names: string[]): void {
  if ('external_table' in source) {
    if (!names.includes(source.external_table.name)) {
      names.push(source.external_table.name);
    }
  } else if ('subquery' in source) {
    collectInputs(untypedSelect(source.subquery.query).source, names);
  } else if ('union_all' in source) {
    for (const arm of source.union_all.arms) {
      collectInputs(untypedSelect(arm).source, names);
    }
  } else {
    collectInputs(source.join.left, names);
    collectInputs(source.join.right, names);
  }
}
