import { readdirSync, readFileSync } from 'node:fs';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { planStatementAST } from '@noemata/sql/engine/plan_statement.ts';
import type { InMemoryFragmentProgram } from '@noemata/sql/plan/in_memory_fragment_program.ts';
import type { InMemoryLiteral, StatementPlan } from '@noemata/sql/plan/query_plan.ts';
import { expandedPlanView } from '@noemata/sql/testing/expanded_plan_view.ts';
import { encodeAST } from '../ast_encode.ts';
import type { ClickHouseEngineSettings } from '../engine/clickhouse_engine_settings.ts';
import { ClickHouseStatementReader } from '../engine/clickhouse_statement_reader.ts';
import { parse } from '../parser.ts';
import { scanPlaceholders } from '../placeholders.ts';

/**
 * What the tests of the fragment planner read
 * (`engine/clickhouse_statement_reader.test.ts`,
 * `engine/clickhouse_node_statements.test.ts`): the statement AST of a
 * statement text, a planning of a statement AST, the view of a planning that
 * two plannings are compared by, and the statements of the corpora.
 *
 * @module
 */

/**
 * What the planner returned for a statement, without what depends on how
 * the planner numbered its records: the expanded plan, or the remote
 * reason.
 */
export type PlannerView =
  { plan: unknown } | { remote: { keyword: string; reason: string; refusals: readonly string[] } };

function viewOf(planned: {
  plan: StatementPlan;
  parameters: readonly InMemoryLiteral[];
}): PlannerView {
  const { plan } = planned;
  if ('remote' in plan) {
    const { keyword, reason, refusals } = plan.remote;
    return { remote: { keyword, reason, refusals: [...refusals].sort() } };
  }
  const view = expandedPlanView(plan.statement, planned.parameters) as Record<string, unknown>;
  return { plan: { ...view, refusals: [...plan.statement.refusals].sort() } };
}

/** `plan` for a plan, and the keyword of a remote result. */
export function viewSummary(view: PlannerView): string {
  return 'plan' in view ? 'plan' : view.remote.keyword;
}

/** The fragment of the parse of `sql`, written into `region`. */
export function statementFragment(sql: string, region: ASTRegion): ASTFragment {
  return encodeAST(new ASTWriter(region), parse(sql));
}

/**
 * The statement AST of `root`, the fragment of the parse of `sql`: the
 * root binds each placeholder name to a position in the order of its first
 * use, as an executed statement does, with its value from `parameters`.
 */
export function parsedStatementAST(
  sql: string,
  root: ASTFragment,
  parameters: Readonly<Record<string, unknown>>,
): StatementAST {
  return boundStatementAST(root, root.region, [root.region], placeholderValues(sql, parameters));
}

/** The value of `parameters` for each placeholder name of `sql`, in the order of its first use. */
export function placeholderValues(
  sql: string,
  parameters: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const { name } of scanPlaceholders(sql)) {
    values[name] = parameters[name];
  }
  return values;
}

/** One planning of the fragment planner. */
export interface FragmentPlanning {
  readonly view: PlannerView;
  /** The program of each fragment that the plan uses; none for a remote result. */
  readonly fragments: readonly InMemoryFragmentProgram[];
}

/** The fragment planner's result for `statement` under `settings`. */
export function fragmentPlanning(
  statement: StatementAST,
  settings: ClickHouseEngineSettings,
  programs: FragmentPrograms,
): FragmentPlanning {
  const planned = planStatementAST(
    new ClickHouseStatementReader(statement, settings),
    statement.parameters,
    programs,
  );
  return {
    view: viewOf(planned),
    fragments: 'remote' in planned.plan ? [] : planned.plan.statement.fragments,
  };
}

/** The view of the fragment planner's result for `statement` under `settings`. */
export function fragmentPlannerView(
  statement: StatementAST,
  settings: ClickHouseEngineSettings,
  programs: FragmentPrograms,
): PlannerView {
  return fragmentPlanning(statement, settings, programs).view;
}

/**
 * Whether the two plannings use a common fragment program. A planning makes
 * the programs of its plan, so two plannings share one only when the
 * planner kept it between them (`FragmentPrograms`).
 */
export function sharesProgram(first: FragmentPlanning, second: FragmentPlanning): boolean {
  return first.fragments.some((program) => second.fragments.includes(program));
}

const INTEGER_TYPE = /^U?Int(8|16|32|64)$/;

/**
 * A value for each placeholder of `sql` whose declared type the planner
 * reads a value of: a string, an integer, a number with a fraction or a
 * boolean. A placeholder of another type, such as `Identifier`, has none.
 */
export function synthesizedParameters(sql: string): Record<string, unknown> {
  const parameters: Record<string, unknown> = {};
  for (const { name, type } of scanPlaceholders(sql)) {
    if (type === 'String') {
      parameters[name] = 'x';
    } else if (INTEGER_TYPE.test(type)) {
      parameters[name] = 3;
    } else if (type === 'Float64') {
      parameters[name] = 1.5;
    } else if (type === 'Bool') {
      parameters[name] = true;
    }
  }
  return parameters;
}

const STRING_LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const STATEMENT_START = /^\s*(SELECT|WITH)\s/i;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t' };

/**
 * The distinct string literals that start with `SELECT` or `WITH` in the
 * test files of `directories`, in the order they are found. A template
 * literal with a substitution is left out.
 */
export function harvestedStatements(directories: readonly URL[]): string[] {
  const statements = new Set<string>();
  for (const directory of directories) {
    for (const name of readdirSync(directory).sort()) {
      if (!name.endsWith('.test.ts')) {
        continue;
      }
      const source = readFileSync(new URL(name, directory), 'utf8');
      for (const match of source.matchAll(STRING_LITERAL)) {
        const template = match[3];
        const text = match[1] ?? match[2] ?? template!;
        if ((template === undefined || !template.includes('${')) && STATEMENT_START.test(text)) {
          statements.add(
            text.replace(/\\([\s\S])/g, (_, character: string) => ESCAPES[character] ?? character),
          );
        }
      }
    }
  }
  return [...statements];
}
