import { literalValueType, type InMemoryValueType } from '../plan/in_memory_type.ts';
import { nodeAccounting } from '../node_accounting.ts';
import { MAX_NESTING_DEPTH } from '../plan/plan_nesting_depth.ts';
import { keptFragmentUse, perExecutionFragmentUse } from '../plan/plan_fragments.ts';
import { WHERE_EXPRESSION } from '../plan/plan_refusals.ts';
import { ok, remoteFor, type Result } from '../plan/plan_result.ts';
import type { InMemoryLiteral } from '../plan/query_plan.ts';
import type { PlanExpr, PlanLowered } from '../plan/untyped_plan.ts';
import { NO_CURSOR, NULL_OPERAND, type Cursor } from './cursor.ts';
import type { KeptFragmentProgram } from './fragment_programs.ts';
import {
  answerName,
  nestedPathRefusal,
  type ScalarWithBinding,
  type SelectScope,
} from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';
import {
  HoleRead,
  numberTextType,
  numberTextValue,
  parameterHole,
  PresenceRead,
  type ParameterHole,
} from './parameter_reads.ts';
import type {
  ExpressionForm,
  ParameterLiterals,
  PlanExpressionRead,
  StatementReader,
} from './statement_reader.ts';

const NO_RESOLVER: PlanExpressionRead = () => undefined;

const NULL_TYPE = literalValueType(null);

/**
 * Plans a WHERE expression read in `scope`. Every operand must plan;
 * `resolve` plans a read before the planner reads it (see
 * {@link createExpressionPlanner}).
 */
export function planPredicate(
  expression: Cursor,
  ctx: StatementPlanContext,
  scope: SelectScope,
  resolve: PlanExpressionRead,
): Result<PlanExpr> {
  const planned = createExpressionPlanner(ctx, scope, NO_CURSOR, resolve)(expression);
  return planned === undefined ? remoteFor(WHERE_EXPRESSION) : ok(planned);
}

/**
 * A planner of the scalar expressions of one select, whose names are read
 * in `scope`. `hidden` is the aliased select item whose expression is
 * planned, whose alias does not answer a name (see `answerName`), or
 * `NO_CURSOR`; `resolve` plans a read before its identifier is read as a
 * source column. The dialect lowers each operation, and the planner plans
 * every operand it names.
 */
export function createExpressionPlanner(
  ctx: StatementPlanContext,
  scope: SelectScope,
  hidden: Cursor,
  resolve: PlanExpressionRead = NO_RESOLVER,
): PlanExpressionRead {
  const { reader, code } = ctx;
  const resolving = new Set<string>();
  // Each scalar `WITH` binding is planned once, and every read of its name
  // reads the planned body by its binding index. Planning it per read grows
  // the plan exponentially in a chain such as `WITH v AS w0, w0 + w0 AS w1,
  // …`. A name answers one binding in a select, so the name keys its read.
  const planned = new Map<string, PlanExpr | undefined>();
  let depth = 0;
  const operand = (expression: Cursor): PlanLowered | undefined => {
    if (expression === NULL_OPERAND) {
      return code.constant(null, NULL_TYPE, ++ctx.constants);
    }
    depth++;
    const result = depth > MAX_NESTING_DEPTH ? undefined : planRead(expression);
    depth--;
    return result;
  };
  return (expression) => {
    // A resolver may plan another expression with this planner while it plans one.
    const outer = depth;
    depth = 0;
    const result = planRead(expression);
    depth = outer;
    return result;
  };

  function planRead(expression: Cursor): PlanExpr | undefined {
    const form = reader.expressionForm(expression);
    const identifier = form === 'identifier' ? reader.identifier(expression) : undefined;
    const answer =
      identifier === undefined ? undefined : answerName(reader, identifier, scope, hidden);
    if (answer !== undefined && 'binding' in answer && !answer.binding.column_first) {
      return planBinding(answer.binding, expression);
    }
    const resolved = resolve(expression);
    if (resolved !== undefined) {
      return resolved;
    }
    if (answer === undefined || identifier === undefined) {
      return planOwn(expression, form);
    }
    if (nestedPathRefusal(identifier) !== undefined) {
      return undefined;
    }
    return 'binding' in answer
      ? planBinding(answer.binding, expression)
      : code.name(identifier, answer.reads);
  }

  /**
   * The read of the scalar WITH binding `binding` by the identifier
   * `expression`, whose body is planned once in the scope of the reader. A
   * binding that a source column can replace is read even when its body
   * does not plan.
   */
  function planBinding(binding: ScalarWithBinding, expression: Cursor): PlanExpr | undefined {
    const { name, entry, column_first } = binding;
    if (planned.has(name)) {
      return planned.get(name);
    }
    if (resolving.has(name)) {
      return undefined;
    }
    resolving.add(name);
    const body = operand(reader.withScalarBody(entry)) as PlanExpr | undefined;
    resolving.delete(name);
    const result: PlanExpr | undefined =
      body === undefined && !column_first
        ? undefined
        : code.name(reader.identifier(expression), {
            binding: {
              body: body === undefined ? null : ctx.bindings.push(body) - 1,
              column_first,
            },
          });
    planned.set(name, result);
    return result;
  }

  /** The plan of an expression other than a name that a binding or `resolve` answers. */
  function planOwn(expression: Cursor, form: ExpressionForm): PlanExpr | undefined {
    if (form === 'literal') {
      const value = literalValue(reader, expression);
      return value === undefined
        ? undefined
        : code.constant(value, literalType(reader, expression, value), ++ctx.constants);
    }
    if (form === 'parameter') {
      return planParameter(ctx, expression);
    }
    if (form !== 'operation') {
      return undefined;
    }
    const head = reader.direct(expression);
    if (reader.keptRegion(head) !== -1) {
      const kept = ctx.programs.kept(reader, head);
      if (
        kept.program !== null &&
        depth + kept.height <= MAX_NESTING_DEPTH &&
        keepsShape(kept, head)
      ) {
        return planKeptUse(kept, head);
      }
    }
    const lowered = reader.lower(expression, operand);
    if (lowered !== undefined && typeof lowered === 'object' && 'refused' in lowered) {
      ctx.refusals.add(lowered.refused);
      return undefined;
    }
    return lowered === undefined ? undefined : perExecutionFragmentUse(lowered, ctx);
  }

  /**
   * Whether the holes and references among the leaves of `kept` read in the
   * environment of `expression` as the body read them, as single values.
   */
  function keepsShape(kept: KeptFragmentProgram, expression: Cursor): boolean {
    if (!kept.indirect) {
      return true;
    }
    const { leaves } = kept;
    for (let index = 0; index < leaves.length; index++) {
      const local = leaves[index]!;
      if (local !== NULL_OPERAND) {
        const leaf = reader.at(expression, local);
        if (reader.indirect(leaf) && !reader.isValue(leaf)) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * The use of the kept program of `expression`, whose arguments are its
   * leaves planned in the environment of `expression`. Every leaf is
   * planned, so the planner records the refusal of each one.
   */
  function planKeptUse(kept: KeptFragmentProgram, expression: Cursor): PlanExpr | undefined {
    const { leaves } = kept;
    const mark = code.mark();
    let complete = true;
    for (let index = 0; index < leaves.length; index++) {
      const local = leaves[index]!;
      const argument = operand(
        local === NULL_OPERAND ? NULL_OPERAND : reader.at(expression, local),
      ) as PlanExpr | undefined;
      if (argument === undefined) {
        complete = false;
      } else if (complete) {
        code.push(argument);
      }
    }
    if (!complete) {
      code.release(mark);
      return undefined;
    }
    return keptFragmentUse(kept.program!, mark, ctx);
  }
}

/**
 * The value hole of the statement parameter at `expression`, or `undefined`
 * when its value does not plan (`parameterHole`). The read is recorded, so
 * that an execution with other values can replay the planning.
 */
function planParameter(ctx: StatementPlanContext, expression: Cursor): PlanExpr | undefined {
  const { reader, parameters, code } = ctx;
  const position = reader.parameterPosition(expression);
  const value = parameters.values[position];
  const literals = reader.parameterLiterals(expression);
  const type = reader.parameterType(expression);
  const hole = parameterHole(literals, type, value);
  const accounting = nodeAccounting?.engine;
  if (accounting !== undefined && accounting !== null) {
    accounting.recordValueType(position, valueTypeLabel(literals, value, hole));
  }
  if (hole === undefined) {
    parameters.read(new HoleRead(position, literals, type, hole, -1));
    return undefined;
  }
  const index = parameters.index(position, hole.value, hole.hole);
  parameters.read(new HoleRead(position, literals, type, hole, index));
  return code.parameter(index, hole.hole);
}

/** The accounting's name of what a planning read of a parameter's value. */
function valueTypeLabel(
  literals: ParameterLiterals | null,
  value: unknown,
  hole: ParameterHole | undefined,
): InMemoryValueType | string {
  const literal = literals?.literal(value);
  if (literal === undefined) {
    return typeof value;
  }
  if ('number' in literal) {
    return hole === undefined
      ? 'number text out of range'
      : (hole.hole ?? literalValueType(hole.value));
  }
  return 'string' in literal ? 'string' : 'bool';
}

/**
 * Whether the parameter at `expression` declares a type the planner reads,
 * or none, and the statement holds a value for it.
 */
export function isBoundParameter(ctx: StatementPlanContext, expression: Cursor): boolean {
  const { reader, parameters } = ctx;
  const position = reader.parameterPosition(expression);
  let bound = false;
  if (reader.parameterType(expression) !== undefined) {
    bound = parameters.values[position] !== undefined;
    parameters.read(new PresenceRead(position, bound));
  }
  nodeAccounting?.engine?.recordValuePresence(position, bound);
  return bound;
}

/** The value of the literal at `expression`, or `undefined` for a number outside the 64-bit range. */
function literalValue(reader: StatementReader, expression: Cursor): InMemoryLiteral | undefined {
  switch (reader.literalKind(expression)) {
    case 'null':
      return null;
    case 'string':
      return reader.literalText(expression);
    case 'bool':
      return reader.literalBool(expression);
    case 'number':
      return numberTextValue(reader.literalText(expression));
  }
}

/** The type the statement text gives the literal at `expression` with value `value`. */
function literalType(
  reader: StatementReader,
  expression: Cursor,
  value: InMemoryLiteral,
): InMemoryValueType {
  return reader.literalKind(expression) === 'number' &&
    (typeof value === 'number' || typeof value === 'bigint')
    ? numberTextType(reader.literalText(expression), value)
    : literalValueType(value);
}
