import {
  analyzeAround,
  createInMemoryExpressionAnalyzer,
  type InMemoryExpressionAnalysis,
  type KnownEffects,
} from './analyze_in_memory_expression.ts';
import { bindExpression, visitOperationReads } from './bind_in_memory_plan.ts';
import {
  fragmentRoleIndex,
  type InMemoryFragmentProgram,
  type InMemoryFragmentRole,
  type InMemoryFragmentTyped,
  type InMemoryFragmentTyping,
} from './in_memory_fragment_program.ts';
import { createInMemoryValueIdentity } from './in_memory_expression_identity.ts';
import { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import { InMemoryTableColumns } from './in_memory_table_columns.ts';
import { InMemoryTypingReads } from './in_memory_typing_reads.ts';
import { literalValueType, scalarType, type InMemoryValueType } from './in_memory_type.ts';
import type {
  InMemoryOp,
  InMemoryOperands,
  InMemoryRuleSettings,
  InMemoryTypeRules,
} from './in_memory_type_rules.ts';
import {
  AGGREGATE_ORDER_BY_EXPRESSION,
  ARRAY_JOIN_ARRAY,
  GROUP_BY_EXPRESSION,
  HAVING_EXPRESSION,
  HAVING_WITHOUT_GROUPING,
  JOIN_EQUALITY_KEY,
  JOIN_KEY_TYPES,
  JOIN_ON_EXPRESSION,
  JOIN_OUTPUT_ALIASES,
  JOIN_UNMATCHED_SEMANTICS,
  ORDER_BY_LIST,
  ORDER_BY_MAP,
  PROJECTION_RESULT_TYPE,
  SELECT_AGGREGATE,
  SELECT_EXPRESSION,
  UNION_COLUMN_COUNT,
  UNION_COLUMN_TYPES,
  unsupportedItem,
  WHERE_EXPRESSION,
  WINDOW_FUNCTION,
  WINDOW_ORDER_EXPRESSION,
  WINDOW_PARTITION_EXPRESSION,
} from './plan_refusals.ts';
import type { RemoteReason } from './plan_result.ts';
import type {
  InMemoryAggregate,
  InMemoryArrayJoin,
  InMemoryComputedColumn,
  InMemoryExpression,
  InMemoryJoinColumn,
  InMemoryLiteral,
  InMemoryLiteralValue,
  InMemoryOrderByItem,
  InMemoryQueryPlan,
  InMemoryQuerySource,
  InMemoryTableOperation,
  InMemoryTypedExpression,
  InMemoryWindowColumn,
  InMemoryWindowOrderItem,
  QueryPlanRemote,
} from './query_plan.ts';
import {
  AGGREGATE,
  AGGREGATE_ARGUMENTS,
  aggregateOp,
  ARRAY_JOIN,
  CONSTANT,
  codeType,
  constantLiteral,
  EMPTY_PLAN_CODE,
  FRAGMENT,
  FRAGMENT_ARGUMENTS,
  NAME,
  nameIdentifier,
  OUTPUT,
  PARAMETER,
  READS_BINDING,
  READS_SHADOWED,
  WINDOW,
  type PlanCode,
} from './plan_code.ts';
import type {
  PlanBody,
  PlanExpr,
  UntypedGroupedSelect,
  UntypedJoin,
  UntypedQuery,
  UntypedRowSelect,
  UntypedSlice,
  UntypedSource,
  UntypedStatementPlan,
  UntypedWindowColumn,
  UntypedWithNames,
} from './untyped_plan.ts';
import { lastPart, unqualifiedName } from './untyped_plan.ts';

/**
 * A typed plan with what its typing read from the parameter values, or the
 * reason the statement runs in the database.
 */
export type TypedPlan =
  { plan: InMemoryQueryPlan; reads: InMemoryTypingReads } | { remote: QueryPlanRemote };

/**
 * Types `plan` against input tables with the columns `inputs` and the
 * execution parameters `parameters` through `rules`: each source is checked
 * against the inputs, each name is resolved against the columns of its
 * select's source, each expression is typed bottom-up from the input column
 * types and the values of its value holes, and every clause becomes the
 * operations that execute it. The typing reads the inputs only through
 * `inputs`. A remote result names the first table, name, expression or
 * column that does not type, with the refusal keywords of planning and
 * typing.
 */
export function typeInMemoryPlan(
  plan: UntypedStatementPlan,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
  rules: InMemoryTypeRules,
  parameters: readonly InMemoryLiteral[],
): TypedPlan {
  const typer = new PlanTyper(
    rules,
    plan.settings,
    inputs,
    plan.bindings,
    plan.refusals,
    parameters,
    plan.fragments,
    plan.code,
  );
  const typed = typer.query(plan.query, false);
  return typed instanceof TypingRefusal
    ? { remote: { ...typed.reason, refusals: typer.refusals() } }
    : { plan: typed.plan, reads: typer.reads() };
}

/** The reason one clause does not type. */
class TypingRefusal {
  readonly reason: RemoteReason;

  constructor(reason: RemoteReason) {
    this.reason = reason;
  }
}

/**
 * The columns of a typed source as the clauses of the select above it read
 * them: a table's or a subquery's columns by name, which is also their ref,
 * under the source's qualifier (`null` for an unnamed subquery); or a
 * join's output columns, typed as `types` gives them by column index, or as
 * the columns themselves when `types` is `null`.
 */
type SourceColumns =
  | { table: { schema: InMemoryTableColumns; qualifier: string | null } }
  | {
      join: {
        columns: readonly InMemoryJoinColumn[];
        types: readonly (InMemoryValueType | undefined)[] | null;
      };
    };

/** A typed source and the columns it exposes to the select above it. */
interface TypedSource {
  readonly source: InMemoryQuerySource;
  readonly columns: SourceColumns;
}

/** What an expression of one clause reads. */
interface TypingScope {
  /** The columns of the select's source, which the expression's names read. */
  readonly columns: SourceColumns;
  /** Whether the expression can read a scalar WITH binding. */
  readonly bound: boolean;
  /** The grouping of an expression over grouped rows, or `null` over source rows. */
  readonly group: GroupTyping | null;
  /** The window columns lifted out of the computed item that holds the expression. */
  readonly windows: readonly InMemoryWindowColumn[];
  /**
   * Whether a fragment use types through the fragment's typed-code cache.
   * Otherwise the typer reads the body with the use's arguments in place, as
   * it does in a scope that can read scalar WITH bindings, for the keys and
   * grouped rows of a select with grouping keys, and for a join's ON
   * condition.
   */
  readonly cached: boolean;
  /**
   * The array-join element available to source-row expressions in a SELECT,
   * or `null` when the current scope cannot read it, including grouped
   * output expressions, join ON conditions, and fragment bodies.
   */
  readonly arrayJoin: InMemoryTypedExpression | null;
}

/** The element column an `array_join` operation of a select appends. */
const ARRAY_JOIN_ELEMENT = '__array_join';

/** A SELECT's typed array-join operation and the expression that reads its element. */
interface TypedArrayJoin {
  readonly operation: InMemoryArrayJoin;
  readonly element: InMemoryTypedExpression;
}

const NO_WINDOWS: readonly InMemoryWindowColumn[] = [];

/** The use a fragment body is read with in the typer of the body, whose arguments are typed already. */
const NO_USE = -1;

const NO_INPUTS: ReadonlyMap<string, InMemoryTableColumns> = new Map();

/** The scope of a fragment body, which reads nothing but its arguments. */
const FRAGMENT_SCOPE: TypingScope = {
  columns: {
    table: {
      schema: new InMemoryTableColumns({
        columns: new Set(),
        unorderable: new Set(),
        scalar_types: new Map(),
      }),
      qualifier: null,
    },
  },
  bound: false,
  group: null,
  windows: NO_WINDOWS,
  cached: false,
  arrayJoin: null,
};

/** The grouping keys, aggregates and select item values of one aggregating select. */
interface GroupTyping {
  /** The scope of an expression over the select's source rows. */
  readonly rows: TypingScope;
  /**
   * The scope of an aggregate's arguments and filter over the source rows,
   * whose fragment uses type through the typed-code cache unless the select
   * reads scalar WITH bindings.
   */
  readonly arguments: TypingScope;
  readonly identity: (value: object) => string;
  readonly keys: InMemoryComputedColumn[];
  /** The identity of each key's typed value, by key index. */
  readonly keyIdentities: string[];
  /** The typed read of each key's output column, by key index. */
  readonly keyReads: InMemoryTypedExpression[];
  readonly aggregates: InMemoryAggregate[];
  readonly aggregateIdentities: string[];
  readonly aggregateReads: InMemoryTypedExpression[];
  /** The typed value of each select item, by item index. */
  readonly outputs: InMemoryTypedExpression[];
}

/** The effects of a column read, which depend on the row. */
const ROW_EFFECTS: InMemoryExpressionAnalysis = {
  rowDependent: true,
  mayThrow: false,
  volatile: false,
};

const NO_KNOWN: KnownEffects = { expressions: [], effects: [] };

/** A typed query, with its output columns when the query is a subquery. */
interface TypedQuery {
  readonly plan: InMemoryQueryPlan;
  readonly output: InMemoryTableColumns | null;
}

/** One typing of a fragment body for the arguments of one use. */
interface FragmentBodyTyping {
  /** The typed body, whose column ref `"i"` and constant with parameter `i` read argument `i`. */
  readonly body: InMemoryTypedExpression;
  /** The arguments a type rule read as options. */
  readonly options: readonly number[];
  /** The arguments a type rule required to be constants without reading their values. */
  readonly constants: readonly number[];
  /** Arguments whose type rules read only by kind and nullability. */
  readonly kinds: readonly number[];
  readonly refusals: readonly string[];
}

/** The typing of one statement plan. */
class PlanTyper {
  readonly #rules: InMemoryTypeRules;
  readonly #settings: InMemoryRuleSettings;
  readonly #inputs: ReadonlyMap<string, InMemoryTableColumns>;
  /** The body of each scalar WITH binding, by index. */
  readonly #bindings: readonly PlanExpr[];
  /**
   * The typed body of each scalar WITH binding over the rows that first
   * read it, and over the grouped rows of an aggregating select, by index;
   * `null` for one that does not type.
   */
  readonly #rowBindings: (InMemoryTypedExpression | null | undefined)[];
  readonly #groupBindings: (InMemoryTypedExpression | null | undefined)[];
  /** The effects of each typed binding body under a binding scope, by index. */
  readonly #rowBindingEffects: InMemoryExpressionAnalysis[] = [];
  readonly #groupBindingEffects: InMemoryExpressionAnalysis[] = [];
  /** The refusal keywords of planning. */
  readonly #planned: readonly string[];
  /** The type rules' refusal keywords, in the order typing found them. */
  readonly #refusals: string[] = [];
  /** The execution parameters, which the value holes read. */
  readonly #parameters: readonly InMemoryLiteral[];
  /** The index of each parameter whose value a type rule read as an option. */
  readonly #options: number[] = [];
  /**
   * The index of each parameter that a type rule required to be a constant
   * without reading its value. In the typer of a fragment body, a parameter
   * is an argument, and the body's typed code applies only to uses whose
   * arguments at these indices are constants.
   */
  readonly #constants: number[] = [];
  /**
   * The number of typed reads of each value hole, or of each argument in the
   * typer of a fragment body, by parameter index. A rule reads a typed
   * value's type through the value that a read returned.
   */
  readonly #typeReads: number[] = [];
  /**
   * The number of reads of {@link #typeReads} whose type a rule read only as
   * a kind and a nullability (`sameValueTypeKind`).
   */
  readonly #kindReads: number[] = [];
  /** The index of each value hole typed from its execution parameter's value. */
  readonly #holes: number[] = [];
  /** The program of each fragment of the plan, by fragment index. */
  readonly #fragments: readonly InMemoryFragmentProgram[];
  /** The records of the plan's expressions. */
  readonly #code: PlanCode;
  /**
   * The typed arguments a fragment body reads, in the typer of one body;
   * empty in the typer of a plan.
   */
  #arguments: readonly InMemoryTypedExpression[] = [];
  /**
   * The effects of the expression the last {@link expression} call typed
   * in a scope that reads scalar WITH bindings, which the caller reads
   * right after the call.
   */
  effects: InMemoryExpressionAnalysis = ROW_EFFECTS;

  constructor(
    rules: InMemoryTypeRules,
    settings: InMemoryRuleSettings,
    inputs: ReadonlyMap<string, InMemoryTableColumns>,
    bindings: readonly PlanExpr[],
    planned: readonly string[],
    parameters: readonly InMemoryLiteral[],
    fragments: readonly InMemoryFragmentProgram[],
    code: PlanCode,
  ) {
    this.#fragments = fragments;
    this.#code = code;
    this.#rules = rules;
    this.#settings = settings;
    this.#inputs = inputs;
    this.#bindings = bindings;
    this.#rowBindings = new Array(bindings.length);
    this.#groupBindings = new Array(bindings.length);
    this.#planned = planned;
    this.#parameters = parameters;
  }

  /**
   * The typed value hole of execution parameter `index`: a literal of the
   * execution's value that keeps the parameter index, typed as `type`, or as
   * the value types it when `type` is `null`; the type of such a hole then
   * becomes part of what the typing read.
   */
  parameter(index: number, type: InMemoryValueType | null): InMemoryTypedExpression {
    const value = this.#parameters[index]!;
    if (type === null && !this.#holes.includes(index)) {
      this.#holes.push(index);
    }
    this.#typeReads[index] = (this.#typeReads[index] ?? 0) + 1;
    return {
      expression: { literal: { value, id: null, parameter: index } },
      type: type ?? literalValueType(value),
    };
  }

  /** What the typing read from the execution parameters' values. */
  reads(): InMemoryTypingReads {
    return new InMemoryTypingReads(
      this.#holes,
      this.#options,
      this.#parameters,
      this.#readsOnlyKinds(),
    );
  }

  /**
   * Returns parameter indices whose types every read used only by kind and
   * nullability, so values of the same kind and nullability type alike.
   */
  #readsOnlyKinds(): number[] {
    const reads = this.#typeReads;
    const kinds = this.#kindReads;
    const indices: number[] = [];
    for (let index = 0; index < reads.length; index++) {
      const count = reads[index];
      if (count !== undefined && count === kinds[index]) {
        indices.push(index);
      }
    }
    return indices;
  }

  /** Counts a type read of `expression` that used only its kind and nullability. */
  #readKind(expression: InMemoryExpression): void {
    const index = 'literal' in expression ? expression.literal.parameter : undefined;
    if (index !== undefined) {
      this.#kindReads[index] = (this.#kindReads[index] ?? 0) + 1;
    }
  }

  /** The typed constant or value hole at `at`. */
  leaf(at: PlanExpr): InMemoryTypedExpression {
    const code = this.#code;
    if (code.ops[at] === CONSTANT) {
      return { expression: { literal: constantLiteral(code, at) }, type: codeType(code, at + 2)! };
    }
    return this.parameter(code.ops[at + 1]!, codeType(code, at + 2));
  }

  get code(): PlanCode {
    return this.#code;
  }

  /** The body of the fragment that the fragment use at `at` applies. */
  fragmentBody(at: PlanExpr): PlanBody {
    return this.#fragments[this.#code.ops[at + 1]!]!.body;
  }

  /**
   * The literal of `expression` when it is a constant, for a type rule that
   * reads its value as an option; the value of a value hole then becomes part
   * of what the typing read.
   */
  constant(expression: InMemoryExpression | undefined): InMemoryLiteralValue | undefined {
    if (expression === undefined || !('literal' in expression)) {
      return undefined;
    }
    const { literal } = expression;
    const index = literal.parameter;
    if (index !== undefined && !this.#options.includes(index)) {
      this.#options.push(index);
    }
    return literal;
  }

  /**
   * Whether `expression` is a constant or a value hole, for a type rule that
   * places it in its instruction without reading its value, and that reads
   * only the kind and the nullability of its type.
   */
  isConstant(expression: InMemoryExpression | undefined): boolean {
    if (expression === undefined || !('literal' in expression)) {
      return false;
    }
    this.#requireConstant(expression);
    this.#readKind(expression);
    return true;
  }

  /** Records that typing requires `expression` to be constant. */
  #requireConstant(expression: InMemoryExpression): void {
    const index = 'literal' in expression ? expression.literal.parameter : undefined;
    if (index !== undefined && !this.#constants.includes(index)) {
      this.#constants.push(index);
    }
  }

  get rules(): InMemoryTypeRules {
    return this.#rules;
  }

  get settings(): InMemoryRuleSettings {
    return this.#settings;
  }

  /** The refusal keywords of planning and then of typing, each once. */
  refusals(): readonly string[] {
    const refusals = [...this.#planned];
    for (const keyword of this.#refusals) {
      if (!refusals.includes(keyword)) {
        refusals.push(keyword);
      }
    }
    return refusals;
  }

  /** Records a refusal keyword of the type rules. */
  refuse(keyword: string): void {
    this.#refusals.push(keyword);
  }

  /** The typed `query`, with its output columns when `output` says it is read as a subquery. */
  query(query: UntypedQuery, output: boolean): TypedQuery | TypingRefusal {
    return 'rows' in query
      ? this.#rowSelect(query.rows, output)
      : this.#groupedSelect(query.grouped, output);
  }

  /**
   * The typed `expression` in `scope`. Under scalar bindings, an expression
   * whose effects the dialect cannot reproduce lazily does not type, and
   * {@link effects} holds the effects of one that types.
   */
  expression(expression: PlanExpr, scope: TypingScope): InMemoryTypedExpression | undefined {
    return this.read(null, expression, scope);
  }

  /**
   * {@link expression} of the fragment body node `node` read with the
   * arguments of the fragment use at `at`, or of the expression `at` when
   * `node` is `null`.
   */
  read(node: PlanBody | null, at: number, scope: TypingScope): InMemoryTypedExpression | undefined {
    if (scope.group !== null && scope.group.keys.length > 0) {
      const term = new GroupedTerm(this, node, at, scope);
      const typed = term.grouped();
      this.effects = term.groupedEffects;
      return typed;
    }
    return this.checked(this.#typeExpression(node, at, scope), scope);
  }

  /**
   * The typed `expression` in `scope` for `role`: as a value, or converted by
   * the dialect's `result` or `condition` rule. `undefined` when the
   * expression does not type, `null` when the role's rule refuses it.
   */
  typedAs(
    expression: PlanExpr,
    scope: TypingScope,
    role: InMemoryFragmentRole,
  ): InMemoryTypedExpression | undefined | null {
    return this.#typedAs(null, expression, scope, role);
  }

  #typedAs(
    node: PlanBody | null,
    at: number,
    scope: TypingScope,
    role: InMemoryFragmentRole,
  ): InMemoryTypedExpression | undefined | null {
    if (
      node === null &&
      this.#code.ops[at] === FRAGMENT &&
      scope.cached &&
      (scope.group === null || scope.group.keys.length === 0)
    ) {
      return this.#fragment(at, scope, role);
    }
    const typed = this.read(node, at, scope);
    return typed === undefined ? undefined : (this.#converted(typed, role) ?? null);
  }

  #converted(
    typed: InMemoryTypedExpression,
    role: InMemoryFragmentRole,
  ): InMemoryTypedExpression | undefined {
    switch (role) {
      case 'value':
        return typed;
      case 'projection':
      case 'group':
        return this.#rules.result(typed, role);
      case 'predicate':
      case 'branch':
        return this.#rules.condition(typed, role);
    }
  }

  /**
   * The typed fragment use `use` in `scope` for `role`, through the
   * fragment's typed-code cache: the arguments are typed in `scope`, and the
   * body once per argument types and per values of the arguments a type rule
   * reads as options.
   */
  #fragment(
    use: PlanExpr,
    scope: TypingScope,
    role: InMemoryFragmentRole,
  ): InMemoryTypedExpression | undefined | null {
    const { ops } = this.#code;
    const count = ops[use + 2]!;
    const typed: InMemoryTypedExpression[] = new Array(count);
    const types: InMemoryValueType[] = new Array(count);
    for (let index = 0; index < count; index++) {
      const operand = ops[use + FRAGMENT_ARGUMENTS + index]!;
      if (ops[operand] === OUTPUT) {
        // A select item's value has a structure the role's rule may read.
        return this.#typedAs(this.fragmentBody(use), use, { ...scope, cached: false }, role);
      }
      const argument = this.#typeExpression(null, operand, scope);
      if (argument === undefined) {
        return undefined;
      }
      const { expression } = argument;
      if (!('column' in expression) && !('literal' in expression)) {
        // Another fragment's value: the body types over a column in its place
        // only when the rules read the value as such a column.
        if (!this.#rules.readsAsColumn(argument)) {
          return this.#typedAs(this.fragmentBody(use), use, { ...scope, cached: false }, role);
        }
      }
      typed[index] = argument;
      types[index] = argument.type;
    }
    const program = this.#fragments[ops[use + 1]!]!;
    const value = (index: number) => {
      const expression = typed[index]!.expression;
      return 'literal' in expression ? expression.literal.value : undefined;
    };
    let entry = program.find(this.#settings, types, value);
    // The typed body of a new entry, which fills the role of this use.
    let body: InMemoryTypedExpression | undefined;
    if (entry === undefined) {
      const typing = this.#typeBody(program, typed);
      if (typing === undefined) {
        return undefined;
      }
      body = typing.body;
      entry = this.#addEntry(program, typed, types, typing);
    }
    for (const keyword of entry.refusals) {
      this.#refusals.push(keyword);
    }
    for (const option of entry.options) {
      // An option read from a value hole is part of what the typing read.
      this.constant(typed[option]!.expression);
    }
    for (const argument of entry.constants) {
      // A constant argument of a nested fragment's code is a constant argument of this body.
      this.#requireConstant(typed[argument]!.expression);
    }
    for (const argument of entry.kinds) {
      // The nested fragment's code read only the kind of this argument's type.
      this.#readKind(typed[argument]!.expression);
    }
    const index = fragmentRoleIndex(role);
    let result = entry.roles[index];
    if (result === undefined) {
      // A role the entry has not filled types the body again for this use.
      body ??= this.#typeBody(program, typed)?.body;
      if (body === undefined) {
        return undefined;
      }
      result = entry.roles[index] = this.#fragmentTyped(body, role);
    }
    if ('refused' in result) {
      return null;
    }
    if ('constant' in result) {
      return result.constant;
    }
    if ('argument' in result) {
      return { expression: typed[result.argument]!.expression, type: result.type };
    }
    const expressions: InMemoryExpression[] = new Array(count);
    for (let operand = 0; operand < count; operand++) {
      expressions[operand] = typed[operand]!.expression;
    }
    return {
      expression: { fragment: { code: result.code, arguments: expressions } },
      type: result.type,
    };
  }

  /**
   * Types the body of `program` for the arguments `typed`: the typed body,
   * the arguments a type rule read as options and the refusal keywords of
   * the typing; `undefined`, with the refusal keywords recorded, when the
   * body does not type.
   */
  #typeBody(
    program: InMemoryFragmentProgram,
    typed: readonly InMemoryTypedExpression[],
  ): FragmentBodyTyping | undefined {
    const body = new PlanTyper(
      this.#rules,
      this.#settings,
      NO_INPUTS,
      [],
      [],
      [],
      [],
      EMPTY_PLAN_CODE,
    );
    body.#arguments = typed.map((argument, position): InMemoryTypedExpression => {
      const { expression, type } = argument;
      return 'literal' in expression
        ? {
            expression: {
              literal: { value: expression.literal.value, id: null, parameter: position },
            },
            type,
          }
        : { expression: { column: { ref: String(position) } }, type };
    });
    const result = body.#typeExpression(program.body, NO_USE, FRAGMENT_SCOPE);
    if (result === undefined) {
      for (const keyword of body.#refusals) {
        this.#refusals.push(keyword);
      }
      return undefined;
    }
    return {
      body: result,
      options: body.#options,
      constants: body.#constants,
      kinds: body.#readsOnlyKinds(),
      refusals: body.#refusals,
    };
  }

  /** Adds the entry of `typing` for the arguments `typed` to the fragment's typed-code cache. */
  #addEntry(
    program: InMemoryFragmentProgram,
    typed: readonly InMemoryTypedExpression[],
    types: readonly InMemoryValueType[],
    typing: FragmentBodyTyping,
  ): InMemoryFragmentTyping {
    const { options } = typing;
    const entry: InMemoryFragmentTyping = {
      settings: this.#settings,
      types,
      options,
      values: options.map((option) => {
        const expression = typed[option]!.expression;
        return 'literal' in expression ? expression.literal.value : null;
      }),
      constants: typing.constants,
      kinds: typing.kinds,
      refusals: typing.refusals,
      roles: [],
    };
    program.add(entry);
    return entry;
  }

  /** The typed body `body` of a fragment, converted for `role`. */
  #fragmentTyped(body: InMemoryTypedExpression, role: InMemoryFragmentRole): InMemoryFragmentTyped {
    const converted = this.#converted(body, role);
    if (converted === undefined) {
      return { refused: null };
    }
    const { expression, type } = converted;
    if ('column' in expression) {
      return { argument: Number(expression.column.ref), type };
    }
    if ('literal' in expression) {
      const { parameter } = expression.literal;
      return parameter === undefined ? { constant: converted } : { argument: parameter, type };
    }
    const bound = bindExpression(expression, Number);
    const { mayThrow, volatile } = createInMemoryExpressionAnalyzer<number>()(bound);
    return { code: new InMemoryFragmentCode(bound, mayThrow, volatile), type };
  }

  /** `typed` when its {@link effects} allow it in `scope`, or `undefined`. */
  checked(
    typed: InMemoryTypedExpression | undefined,
    scope: TypingScope,
  ): InMemoryTypedExpression | undefined {
    return typed === undefined || !scope.bound || this.#rules.scalarBinding(this.effects)
      ? typed
      : undefined;
  }

  /**
   * The typed expression that {@link read} reads, in `scope`, without the
   * scalar binding check of its own value; under scalar bindings,
   * {@link effects} holds its effects.
   */
  #typeExpression(
    node: PlanBody | null,
    at: number,
    scope: TypingScope,
  ): InMemoryTypedExpression | undefined {
    const { ops } = this.#code;
    if (node !== null) {
      if ('argument' in node) {
        const { index } = node.argument;
        if (at !== NO_USE) {
          return this.#typeExpression(null, ops[at + FRAGMENT_ARGUMENTS + index]!, scope);
        }
        this.#typeReads[index] = (this.#typeReads[index] ?? 0) + 1;
        return this.#arguments[index];
      }
      const { op, arguments: operands } = node.apply;
      const typedOperands = new TypedOperands(this, operands, at, operands.length, scope);
      const typed = this.#rules.apply(op, typedOperands, this.#settings);
      if (typed !== undefined && 'refused' in typed) {
        this.#refusals.push(typed.refused);
        return undefined;
      }
      if (typed !== undefined && scope.bound) {
        this.effects = analyzeAround(typed.expression, typedOperands);
      }
      return typed;
    }
    switch (ops[at]) {
      case FRAGMENT:
        return scope.cached
          ? (this.#fragment(at, scope, 'value') ?? undefined)
          : this.#typeExpression(this.fragmentBody(at), at, scope);
      case CONSTANT:
      case PARAMETER: {
        const typed = this.leaf(at);
        if (scope.bound) {
          this.effects = analyzeAround(typed.expression, NO_KNOWN);
        }
        return typed;
      }
      case NAME:
        return this.name(at, scope);
      case WINDOW: {
        const window = scope.windows[ops[at + 1]!]!;
        this.effects = ROW_EFFECTS;
        return { expression: { column: { ref: window.output } }, type: window.type };
      }
      case ARRAY_JOIN:
        // The grouped rows read the element only as a grouping key, through `GroupedTerm`.
        this.effects = ROW_EFFECTS;
        return scope.arrayJoin ?? undefined;
    }
    const { group } = scope;
    if (group === null) {
      return undefined;
    }
    this.effects = ROW_EFFECTS;
    return ops[at] === AGGREGATE ? this.aggregate(at, group) : group.outputs[ops[at + 1]!];
  }

  /**
   * The typed read of the name at `at` in `scope`: a source column, or a
   * scalar WITH binding's body typed once per index over the rows or the
   * grouped rows.
   */
  name(at: PlanExpr, scope: TypingScope): InMemoryTypedExpression | undefined {
    const target = nameTarget(this.#code, at, scope.columns);
    if (typeof target === 'string') {
      // Over the grouped rows, a source column is read only as a grouping key.
      const type = scope.group === null ? columnType(scope.columns, target) : undefined;
      this.effects = ROW_EFFECTS;
      return type === undefined ? undefined : { expression: { column: { ref: target } }, type };
    }
    if (!('binding' in target) || target.binding === null) {
      return undefined;
    }
    const index = target.binding;
    const grouped = scope.group !== null;
    const bodies = grouped ? this.#groupBindings : this.#rowBindings;
    const effects = grouped ? this.#groupBindingEffects : this.#rowBindingEffects;
    let body = bodies[index];
    if (body === undefined) {
      body = this.expression(this.#bindings[index]!, scope) ?? null;
      bodies[index] = body;
      effects[index] = this.effects;
    } else {
      this.effects = effects[index]!;
    }
    return body ?? undefined;
  }

  /** The read of the output column of `aggregate`, collected once per typed aggregate value. */
  aggregate(at: PlanExpr, group: GroupTyping): InMemoryTypedExpression | undefined {
    const code = this.#code;
    const { ops } = code;
    let filter: InMemoryExpression | null = null;
    if (ops[at + 2] !== -1) {
      const predicate = this.typedAs(ops[at + 2]!, group.arguments, 'branch');
      if (predicate === undefined || predicate === null) {
        return undefined;
      }
      filter = predicate.expression;
    }
    const kernel = this.#rules.aggregate(
      aggregateOp(code, at),
      new TypedOperands(this, null, at + AGGREGATE_ARGUMENTS, ops[at + 3]!, group.arguments),
      this.#settings,
    );
    if (kernel === undefined) {
      return undefined;
    }
    if ('refused' in kernel) {
      this.#refusals.push(kernel.refused);
      return undefined;
    }
    const value = filter === null ? kernel : { ...kernel, filter };
    const identity = group.identity(value);
    const index = group.aggregateIdentities.indexOf(identity);
    if (index !== -1) {
      return group.aggregateReads[index];
    }
    const output = `__aggregate_${group.aggregates.length}`;
    group.aggregates.push({ output, ...value });
    group.aggregateIdentities.push(identity);
    const read: InMemoryTypedExpression = {
      expression: { column: { ref: output } },
      type: value.type,
    };
    group.aggregateReads.push(read);
    return read;
  }

  #rowSelect(select: UntypedRowSelect, output: boolean): TypedQuery | TypingRefusal {
    const typedSource = this.#source(select.source);
    if (typedSource instanceof TypingRefusal) {
      return typedSource;
    }
    const { source, columns: sourceColumns } = typedSource;
    const bound = withBinding(select.with, sourceColumns);
    if (bound instanceof TypingRefusal) {
      return bound;
    }
    const sourceScope: TypingScope = {
      columns: sourceColumns,
      bound,
      group: null,
      windows: NO_WINDOWS,
      cached: !bound,
      arrayJoin: null,
    };
    const arrayJoin = this.#arrayJoin(select.array_join, sourceScope);
    if (arrayJoin instanceof TypingRefusal) {
      return arrayJoin;
    }
    const scope: TypingScope =
      arrayJoin === null ? sourceScope : { ...sourceScope, arrayJoin: arrayJoin.element };
    // Every window column, projected or lifted out of a computed item, runs
    // in one `window` operation ahead of the `compute` operation that reads
    // them. The computed items share one operation, so the executor evaluates
    // a subexpression that several of them contain once per row.
    const columns: { source: string; output: string }[] = [];
    const windowColumns: InMemoryWindowColumn[] = [];
    const computed: InMemoryComputedColumn[] = [];
    // The type of each projected column, by index, for the output of a subquery.
    const types: (InMemoryValueType | undefined)[] = [];
    for (const item of select.items ?? []) {
      // Hidden names number the items with `*` expanded.
      const index = columns.length;
      if ('star' in item) {
        const refusal = projectStar(columns, types, sourceColumns);
        if (refusal !== null) {
          return refusal;
        }
        continue;
      }
      if ('window' in item) {
        const window = this.#window(item.window.column, `__window_${index}`, scope);
        if (window instanceof TypingRefusal) {
          return window;
        }
        windowColumns.push(window);
        types.push(window.type);
        const refusal = project(columns, window.output, item.window.output);
        if (refusal !== null) {
          return refusal;
        }
        continue;
      }
      if ('name' in item) {
        const { expression, output: alias, aliased } = item.name;
        const target = nameTarget(this.#code, expression, sourceColumns);
        if (typeof target === 'string') {
          if (!aliased && columnsNamed(sourceColumns, alias) > 1) {
            return new TypingRefusal(JOIN_OUTPUT_ALIASES);
          }
          types.push(columnType(sourceColumns, target));
          const refusal = project(columns, target, alias);
          if (refusal !== null) {
            return refusal;
          }
          continue;
        }
        if (!('binding' in target)) {
          return new TypingRefusal(target);
        }
      }
      const {
        output: name,
        expression,
        windows,
        kind,
        call,
      } = 'name' in item
        ? {
            output: item.name.output,
            expression: item.name.expression,
            windows: [],
            kind: 'identifier',
            call: null,
          }
        : item.computed;
      let itemScope = scope;
      if (windows.length > 0) {
        const lifted: InMemoryWindowColumn[] = [];
        for (const column of windows) {
          const window = this.#window(column, `__window_${index}_${lifted.length}`, scope);
          if (window instanceof TypingRefusal) {
            return window;
          }
          lifted.push(window);
          windowColumns.push(window);
        }
        itemScope = { ...scope, windows: lifted };
      }
      const known = this.#refusals.length;
      const result = this.typedAs(expression, itemScope, 'projection');
      if (result === undefined) {
        return new TypingRefusal(
          this.#refusals.length > known ? SELECT_EXPRESSION : unsupportedItem(kind, call),
        );
      }
      if (result === null) {
        return new TypingRefusal(PROJECTION_RESULT_TYPE);
      }
      const source = `__computed_${index}`;
      computed.push({ output: source, expression: result.expression, type: result.type });
      types.push(result.type);
      const refusal = project(columns, source, name);
      if (refusal !== null) {
        return refusal;
      }
    }
    const sorts: InMemoryOrderByItem[] = [];
    for (const { name, desc } of select.sorts) {
      const column = orderByColumn(this.#code, name, columns, sourceColumns);
      if (column instanceof TypingRefusal) {
        return column;
      }
      const refusal = sortTypeRefusal(
        computed.find((item) => item.output === column)?.type ?? columnType(sourceColumns, column),
      );
      if (refusal !== null) {
        return refusal;
      }
      sorts.push({ column, desc });
    }
    const operations: InMemoryTableOperation[] = [];
    if (select.where !== null) {
      const predicate = this.#predicate(select.where, scope, WHERE_EXPRESSION);
      if (predicate instanceof TypingRefusal) {
        return predicate;
      }
      operations.push({ filter: { predicate } });
    }
    const { strings } = this.#rules;
    if (windowColumns.length > 0) {
      operations.push({ window: { columns: windowColumns, strings } });
    }
    if (arrayJoin !== null) {
      insertArrayJoin(operations, arrayJoin.operation);
    }
    if (computed.length > 0) {
      operations.push({ compute: { columns: computed } });
    }
    pushOrdering(operations, sorts, strings, select.slice);
    if (columns.length > 0) {
      operations.push({ project: { columns } });
    }
    return {
      plan: { source, operations },
      // A bare `*` outputs the source's columns; the planner refuses one over a join.
      output: !output
        ? null
        : select.items === null && 'table' in sourceColumns
          ? sourceColumns.table.schema
          : projectedSchema(columns, types, sourceColumns),
    };
  }

  #groupedSelect(select: UntypedGroupedSelect, output: boolean): TypedQuery | TypingRefusal {
    const typedSource = this.#source(select.source);
    if (typedSource instanceof TypingRefusal) {
      return typedSource;
    }
    const { source, columns: sourceColumns } = typedSource;
    const bound = withBinding(select.with, sourceColumns);
    if (bound instanceof TypingRefusal) {
      return bound;
    }
    // A key's value is compared with each node of the grouped expressions as
    // the typer reads them in place, so with grouping keys the keys and those
    // nodes read fragment bodies in place.
    const keyed = select.keys.length > 0;
    const sourceScope: TypingScope = {
      columns: sourceColumns,
      bound,
      group: null,
      windows: NO_WINDOWS,
      cached: !bound,
      arrayJoin: null,
    };
    const arrayJoin = this.#arrayJoin(select.array_join, sourceScope);
    if (arrayJoin instanceof TypingRefusal) {
      return arrayJoin;
    }
    const rows: TypingScope = {
      ...sourceScope,
      cached: !bound && !keyed,
      arrayJoin: arrayJoin?.element ?? null,
    };
    const argumentScope: TypingScope = keyed ? { ...rows, cached: !bound } : rows;
    const group: GroupTyping = {
      rows,
      arguments: argumentScope,
      identity: createInMemoryValueIdentity(),
      keys: [],
      keyIdentities: [],
      keyReads: [],
      aggregates: [],
      aggregateIdentities: [],
      aggregateReads: [],
      outputs: [],
    };
    for (const key of select.keys) {
      const result = this.typedAs(key, rows, 'group');
      if (result === undefined || result === null) {
        return new TypingRefusal(GROUP_BY_EXPRESSION);
      }
      const identity = group.identity(result);
      if (!group.keyIdentities.includes(identity)) {
        // The aggregate's output replaces its input, so no source column can share a key's name.
        const keyOutput = `__group_${group.keys.length}`;
        group.keys.push({ output: keyOutput, ...result });
        group.keyIdentities.push(identity);
        group.keyReads.push({ expression: { column: { ref: keyOutput } }, type: result.type });
      }
    }
    const grouped: TypingScope = {
      columns: sourceColumns,
      bound,
      group,
      windows: NO_WINDOWS,
      cached: !bound,
      arrayJoin: null,
    };
    const columns: InMemoryComputedColumn[] = [];
    const outputs: { source: string; output: string }[] = [];
    for (const item of select.items) {
      if (item.unaliased_name && columnsNamed(sourceColumns, item.output) > 1) {
        return new TypingRefusal(JOIN_OUTPUT_ALIASES);
      }
      const result = this.#result(item.expression, grouped, SELECT_AGGREGATE);
      if (result instanceof TypingRefusal) {
        return result;
      }
      const internal = `__result_${columns.length}`;
      columns.push({ output: internal, ...result });
      group.outputs.push(result);
      outputs.push({ source: internal, output: item.output });
    }
    const operations: InMemoryTableOperation[] = [];
    if (select.where !== null) {
      const predicate = this.#predicate(select.where, argumentScope, WHERE_EXPRESSION);
      if (predicate instanceof TypingRefusal) {
        return predicate;
      }
      operations.push({ filter: { predicate } });
    }
    if (arrayJoin !== null) {
      insertArrayJoin(operations, arrayJoin.operation);
    }
    // These arrays also receive aggregates used only by HAVING and ORDER BY.
    operations.push({
      aggregate: {
        keys: group.keys,
        aggregates: group.aggregates,
        argument_evaluation: select.argument_evaluation,
        signed_zeros: select.signed_zeros,
      },
    });
    if (select.having !== null) {
      const predicate = this.#predicate(select.having, grouped, HAVING_EXPRESSION);
      if (predicate instanceof TypingRefusal) {
        return predicate;
      }
      operations.push({ filter: { predicate } });
    }
    const sorts: InMemoryOrderByItem[] = [];
    for (const item of select.order_by) {
      const result = this.#result(item.expression, grouped, AGGREGATE_ORDER_BY_EXPRESSION);
      if (result instanceof TypingRefusal) {
        return result;
      }
      const refusal = sortTypeRefusal(result.type);
      if (refusal !== null) {
        return refusal;
      }
      const sortOutput = `__result_${columns.length}`;
      columns.push({ output: sortOutput, ...result });
      sorts.push({ column: sortOutput, desc: item.desc });
    }
    if (group.keys.length + group.aggregates.length === 0) {
      return new TypingRefusal(HAVING_WITHOUT_GROUPING);
    }
    operations.push({ compute: { columns } });
    pushOrdering(operations, sorts, this.#rules.strings, select.slice);
    operations.push({ project: { columns: outputs } });
    return {
      plan: { source, operations },
      output: output
        ? projectedSchema(
            outputs,
            group.outputs.map(({ type }) => type),
            sourceColumns,
          )
        : null,
    };
  }

  /** The typed `expression` as a projected value, or `reason` when it does not type. */
  #result(
    expression: PlanExpr,
    scope: TypingScope,
    reason: RemoteReason,
  ): InMemoryTypedExpression | TypingRefusal {
    return this.typedAs(expression, scope, 'projection') ?? new TypingRefusal(reason);
  }

  /** The typed `expression` as a predicate, or `reason` when it does not type. */
  #predicate(
    expression: PlanExpr,
    scope: TypingScope,
    reason: RemoteReason,
  ): InMemoryExpression | TypingRefusal {
    const predicate = this.typedAs(expression, scope, 'predicate');
    return predicate === undefined || predicate === null
      ? new TypingRefusal(reason)
      : predicate.expression;
  }

  /**
   * Types the SELECT's array operand in `scope` over source rows and applies
   * the dialect's array-join rules. Returns `null` when the SELECT has no
   * array join, or a refusal when the operand is unsupported.
   */
  #arrayJoin(array: PlanExpr | null, scope: TypingScope): TypedArrayJoin | null | TypingRefusal {
    if (array === null) {
      return null;
    }
    const typed = this.typedAs(array, scope, 'value');
    const joined = typed === undefined || typed === null ? undefined : this.#rules.arrayJoin(typed);
    if (joined === undefined) {
      return new TypingRefusal(ARRAY_JOIN_ARRAY);
    }
    const { element: type } = joined;
    return {
      operation: { expression: joined.array.expression, output: ARRAY_JOIN_ELEMENT, type },
      element: { expression: { column: { ref: ARRAY_JOIN_ELEMENT } }, type },
    };
  }

  #window(
    column: UntypedWindowColumn,
    output: string,
    scope: TypingScope,
  ): InMemoryWindowColumn | TypingRefusal {
    const argument = column.argument === null ? null : this.expression(column.argument, scope);
    const value = argument === undefined ? undefined : this.#rules.window(column.op, argument);
    if (value === undefined) {
      return new TypingRefusal(WINDOW_FUNCTION);
    }
    const partition: InMemoryExpression[] = [];
    for (const expression of column.partition_by) {
      const typed = this.expression(expression, scope);
      if (typed === undefined || 'list' in typed.type.value || 'map' in typed.type.value) {
        return new TypingRefusal(WINDOW_PARTITION_EXPRESSION);
      }
      partition.push(typed.expression);
    }
    const order: InMemoryWindowOrderItem[] = [];
    for (const item of column.order_by) {
      const typed = this.expression(item.expression, scope);
      if (typed === undefined || 'list' in typed.type.value || 'map' in typed.type.value) {
        return new TypingRefusal(WINDOW_ORDER_EXPRESSION);
      }
      order.push({ expression: typed.expression, desc: item.desc });
    }
    return {
      output,
      value: value.value,
      partition_by: partition,
      order_by: order,
      type: value.type,
    };
  }

  #source(source: UntypedSource): TypedSource | TypingRefusal {
    if ('external_table' in source) {
      const { name, alias } = source.external_table;
      const schema = this.#inputs.get(name);
      return schema === undefined
        ? new TypingRefusal({
            keyword: 'not_external_table',
            reason: `table "${name}" is not an external in-memory table`,
          })
        : { source, columns: { table: { schema, qualifier: alias ?? name } } };
    }
    if ('join' in source) {
      return this.#join(source.join);
    }
    if ('union_all' in source) {
      return this.#unionAll(source.union_all.arms);
    }
    const { query, alias } = source.subquery;
    const typed = this.query(query, true);
    return typed instanceof TypingRefusal
      ? typed
      : {
          source: { subquery: { plan: typed.plan, alias } },
          columns: { table: { schema: typed.output!, qualifier: alias } },
        };
  }

  /**
   * The arms of a `UNION ALL`, each typed as a subquery. The union outputs
   * the first arm's names; the type rules unify each position's types, and a
   * position is unorderable when an arm's column is.
   */
  #unionAll(arms: readonly UntypedQuery[]): TypedSource | TypingRefusal {
    const plans: InMemoryQueryPlan[] = [];
    const outputs: InMemoryTableColumns[] = [];
    for (const arm of arms) {
      const typed = this.query(arm, true);
      if (typed instanceof TypingRefusal) {
        return typed;
      }
      plans.push(typed.plan);
      outputs.push(typed.output!);
    }
    const names = [...outputs[0]!.names()];
    const armNames = outputs.map((output) => [...output.names()]);
    if (armNames.some((list) => list.length !== names.length)) {
      return new TypingRefusal(UNION_COLUMN_COUNT);
    }
    const columns: { output: string; type: InMemoryValueType }[] = [];
    const unorderable = new Set<string>();
    const scalarTypes = new Map<string, InMemoryValueType>();
    for (let position = 0; position < names.length; position++) {
      const types: InMemoryValueType[] = [];
      for (let arm = 0; arm < outputs.length; arm++) {
        const name = armNames[arm]![position]!;
        const type = outputs[arm]!.type(name);
        if (type === undefined) {
          return new TypingRefusal(UNION_COLUMN_TYPES);
        }
        types.push(type);
        if (outputs[arm]!.unorderable(name)) {
          unorderable.add(names[position]!);
        }
      }
      const type = this.#rules.unionColumn(types);
      if (type === undefined) {
        return new TypingRefusal(UNION_COLUMN_TYPES);
      }
      columns.push({ output: names[position]!, type });
      scalarTypes.set(names[position]!, type);
    }
    return {
      source: { union_all: { arms: plans, columns } },
      columns: {
        table: {
          schema: new InMemoryTableColumns({
            columns: new Set(names),
            unorderable,
            scalar_types: scalarTypes,
          }),
          qualifier: null,
        },
      },
    };
  }

  #join(join: UntypedJoin): TypedSource | TypingRefusal {
    const { kind } = join;
    const left = this.#source(join.left);
    if (left instanceof TypingRefusal) {
      return left;
    }
    const right = this.#source(join.right);
    if (right instanceof TypingRefusal) {
      return right;
    }
    if (sharesQualifier(left.columns, right.columns)) {
      return new TypingRefusal({
        keyword: 'join_correlation_names',
        reason: 'JOIN sources require distinct correlation names',
      });
    }
    const sides = new JoinColumns(this.#rules, this.#settings);
    const refusal =
      sides.add(left.columns, kind === 'right' || kind === 'full') ??
      sides.add(right.columns, kind === 'left' || kind === 'full');
    if (refusal !== null) {
      return refusal;
    }
    const leftCount = columnCount(left.columns);
    const { columns, inputTypes, sideRefs } = sides;
    const typed: TypedSource = {
      source: {
        join: { kind, left: left.source, right: right.source, keys: [], predicate: null, columns },
      },
      columns: { join: { columns, types: null } },
    };
    if (join.on === null) {
      return typed;
    }
    const onColumns: SourceColumns = { join: { columns, types: inputTypes } };
    const bound = withBinding(join.with, onColumns);
    if (bound instanceof TypingRefusal) {
      return bound;
    }
    const predicate = this.#predicate(
      join.on,
      // Key extraction reads the typed structure of the whole condition.
      {
        columns: onColumns,
        bound,
        group: null,
        windows: NO_WINDOWS,
        cached: false,
        arrayJoin: null,
      },
      JOIN_ON_EXPRESSION,
    );
    if (predicate instanceof TypingRefusal) {
      return predicate;
    }
    const keys = joinKeys(predicate, leftCount, columns, inputTypes, sideRefs, this.#rules);
    if (keys === undefined) {
      return new TypingRefusal(JOIN_KEY_TYPES);
    }
    const sources = { kind, left: left.source, right: right.source };
    if (keys.length > 0) {
      return { ...typed, source: { join: { ...sources, keys, predicate, columns } } };
    }
    // A keyless join is a cross product — allow it only when the ON is
    // trivially true (an ungrouped detection joins its single rows `ON
    // true`), so a real ON with unsupported conditions still stays remote
    // instead of degenerating into a Cartesian scan.
    return this.constant(predicate)?.value === true ? typed : new TypingRefusal(JOIN_EQUALITY_KEY);
  }
}

/**
 * The typed operands of one operation, each typed when a rule reads it: the
 * operands `children` of a fragment body node read with the arguments of the
 * use at `at`, or, when `children` is `null`, the `count` expressions whose
 * offsets the code holds from slot `at`.
 */
class TypedOperands implements InMemoryOperands, KnownEffects {
  readonly #typer: PlanTyper;
  readonly #children: readonly PlanBody[] | null;
  readonly #at: number;
  readonly #count: number;
  readonly #scope: TypingScope;
  /** The typed operands a rule read, with their effects, under a binding scope. */
  readonly expressions: InMemoryExpression[] = [];
  readonly effects: InMemoryExpressionAnalysis[] = [];

  constructor(
    typer: PlanTyper,
    children: readonly PlanBody[] | null,
    at: number,
    count: number,
    scope: TypingScope,
  ) {
    this.#typer = typer;
    this.#children = children;
    this.#at = at;
    this.#count = count;
    this.#scope = scope;
  }

  get count(): number {
    return this.#count;
  }

  at(index: number): InMemoryTypedExpression | undefined {
    const typer = this.#typer;
    const children = this.#children;
    const typed =
      children === null
        ? typer.expression(typer.code.ops[this.#at + index]!, this.#scope)
        : typer.read(children[index]!, this.#at, this.#scope);
    if (typed !== undefined && this.#scope.bound) {
      this.expressions.push(typed.expression);
      this.effects.push(typer.effects);
    }
    return typed;
  }

  constant(operand: InMemoryTypedExpression | undefined): InMemoryLiteralValue | undefined {
    return this.#typer.constant(operand?.expression);
  }

  isConstant(operand: InMemoryTypedExpression | undefined): boolean {
    return this.#typer.isConstant(operand?.expression);
  }
}

/**
 * One node of an expression over the grouped rows of a select with
 * grouping keys. Its value over the grouped rows is the key equal to its
 * value over the source rows, an aggregate, a select item's value, or the
 * operation over the grouped values of its operands. Each operand's term
 * keeps both values, so each node is typed once over each row kind.
 */
class GroupedTerm implements InMemoryOperands {
  readonly #typer: PlanTyper;
  /**
   * The operation node of a fragment body this term reads, with the
   * arguments of the use at {@link #at}, or `null` for the expression at
   * {@link #at}, which is not a fragment use.
   */
  readonly #node: Extract<PlanBody, { apply: unknown }> | null;
  readonly #at: number;
  /** The scope over the grouped rows. */
  readonly #scope: TypingScope;
  #operands: GroupedTerm[] | null = null;
  /** Whether a rule reads the operands' values over the source rows. */
  #overRows = false;
  #row: InMemoryTypedExpression | null | undefined = undefined;
  #grouped: InMemoryTypedExpression | null | undefined = undefined;
  rowEffects: InMemoryExpressionAnalysis = ROW_EFFECTS;
  groupedEffects: InMemoryExpressionAnalysis = ROW_EFFECTS;

  /**
   * The term of `node` read with the use at `at`, or of the expression `at`
   * when `node` is `null`: an argument reads as the use's argument, and a
   * fragment use as its fragment's body, so the term compares the
   * operations of the whole expression with the grouping keys.
   */
  constructor(typer: PlanTyper, node: PlanBody | null, at: number, scope: TypingScope) {
    const { ops } = typer.code;
    for (;;) {
      if (node !== null && 'argument' in node) {
        at = ops[at + FRAGMENT_ARGUMENTS + node.argument.index]!;
        node = null;
      } else if (node === null && ops[at] === FRAGMENT) {
        node = typer.fragmentBody(at);
      } else {
        break;
      }
    }
    this.#typer = typer;
    this.#node = node;
    this.#at = at;
    this.#scope = scope;
  }

  get count(): number {
    return this.#node === null ? 0 : this.#node.apply.arguments.length;
  }

  at(index: number): InMemoryTypedExpression | undefined {
    const operand = this.#operand(index);
    return this.#overRows ? operand.row() : operand.grouped();
  }

  constant(operand: InMemoryTypedExpression | undefined): InMemoryLiteralValue | undefined {
    return this.#typer.constant(operand?.expression);
  }

  isConstant(operand: InMemoryTypedExpression | undefined): boolean {
    return this.#typer.isConstant(operand?.expression);
  }

  /** The value over the source rows, or `undefined` for one that reads the grouped rows. */
  row(): InMemoryTypedExpression | undefined {
    if (this.#row === undefined) {
      this.#row = this.#typeRow() ?? null;
    }
    return this.#row ?? undefined;
  }

  /** The value over the grouped rows. */
  grouped(): InMemoryTypedExpression | undefined {
    if (this.#grouped === undefined) {
      this.#grouped = this.#typeGrouped() ?? null;
    }
    return this.#grouped ?? undefined;
  }

  #operand(index: number): GroupedTerm {
    const operands = (this.#operands ??= []);
    return (operands[index] ??= new GroupedTerm(
      this.#typer,
      this.#node!.apply.arguments[index]!,
      this.#at,
      this.#scope,
    ));
  }

  #typeRow(): InMemoryTypedExpression | undefined {
    const typer = this.#typer;
    const node = this.#node;
    const rows = this.#scope.group!.rows;
    if (node === null) {
      const kind = typer.code.ops[this.#at];
      if (kind === AGGREGATE || kind === OUTPUT || kind === WINDOW) {
        return undefined;
      }
      const typed = typer.expression(this.#at, rows);
      this.rowEffects = typer.effects;
      return typed;
    }
    this.#overRows = true;
    const typed = this.#apply(node.apply.op);
    if (typed !== undefined && rows.bound) {
      this.rowEffects = analyzeAround(typed.expression, this.#known(true));
    }
    typer.effects = this.rowEffects;
    return typer.checked(typed, rows);
  }

  #typeGrouped(): InMemoryTypedExpression | undefined {
    const typer = this.#typer;
    const node = this.#node;
    const at = this.#at;
    const { code } = typer;
    const kind = node === null ? code.ops[at] : -1;
    const scope = this.#scope;
    const group = scope.group!;
    if (kind === AGGREGATE) {
      return typer.aggregate(at, group);
    }
    if (kind === OUTPUT) {
      return group.outputs[code.ops[at + 1]!];
    }
    if (kind === NAME && readsBinding(code, at, scope.columns)) {
      // A binding read reads its body over the grouped rows, whose nodes read the keys.
      const typed = typer.name(at, scope);
      this.groupedEffects = typer.effects;
      return typer.checked(typed, scope);
    }
    const row = this.row();
    const key = row === undefined ? undefined : typer.rules.result(row, 'group');
    const index = key === undefined ? -1 : group.keyIdentities.indexOf(group.identity(key));
    if (index !== -1) {
      return group.keyReads[index];
    }
    if (kind === CONSTANT || kind === PARAMETER) {
      this.groupedEffects = this.rowEffects;
      return typer.leaf(at);
    }
    if (node === null) {
      return undefined;
    }
    this.#overRows = false;
    const typed = this.#apply(node.apply.op);
    if (typed !== undefined && scope.bound) {
      this.groupedEffects = analyzeAround(typed.expression, this.#known(false));
    }
    typer.effects = this.groupedEffects;
    return typer.checked(typed, scope);
  }

  #apply(op: InMemoryOp): InMemoryTypedExpression | undefined {
    const typer = this.#typer;
    const typed = typer.rules.apply(op, this, typer.settings);
    if (typed !== undefined && 'refused' in typed) {
      typer.refuse(typed.refused);
      return undefined;
    }
    return typed;
  }

  /** The typed operands and their effects over the source rows or the grouped rows. */
  #known(overRows: boolean): KnownEffects {
    const expressions: InMemoryExpression[] = [];
    const effects: InMemoryExpressionAnalysis[] = [];
    for (const operand of this.#operands ?? []) {
      // A rule can read a later operand without the earlier ones.
      if (operand === undefined) {
        continue;
      }
      const typed = overRows ? operand.#row : operand.#grouped;
      if (typed !== undefined && typed !== null) {
        expressions.push(typed.expression);
        effects.push(overRows ? operand.rowEffects : operand.groupedEffects);
      }
    }
    return { expressions, effects };
  }
}

/**
 * Inserts `join` before the first operation that reads its element. If no
 * operation reads the element, appends `join` after the other operations.
 * ClickHouse expands rows at the first operation that reads the element.
 */
function insertArrayJoin(operations: InMemoryTableOperation[], join: InMemoryArrayJoin): void {
  const index = operations.findIndex((operation) => readsColumn(operation, join.output));
  operations.splice(index === -1 ? operations.length : index, 0, { array_join: join });
}

/** Whether `operation` reads the column `ref` of its input table. */
function readsColumn(operation: InMemoryTableOperation, ref: string): boolean {
  let reads = false;
  visitOperationReads(operation, (read) => {
    reads ||= read === ref;
  });
  return reads;
}

/**
 * Whether an expression of a select over `columns` with the scalar WITH
 * names `names` can read a binding, or the refusal of a binding named like
 * a column of a named source. ClickHouse reads the binding for a named
 * reference and the column for `*` over an unqualified source; over a
 * qualified source it renames the column that `*` returns (`t.v`).
 */
function withBinding(names: UntypedWithNames, columns: SourceColumns): boolean | TypingRefusal {
  const { declared, enclosing } = names;
  const named = 'join' in columns || columns.table.qualifier !== null;
  if (named && declared.some((name) => columnsNamed(columns, name) > 0)) {
    return new TypingRefusal({
      keyword: 'scalar_with_column_conflict',
      reason:
        'a scalar WITH binding named like a column of a named FROM source is not supported in memory',
    });
  }
  return declared.length > 0 || enclosing.some((name) => columnsNamed(columns, name) === 0);
}

/**
 * What the name at `at` of `code` reads in `columns`: the ref of a source
 * column, a scalar WITH binding's body index (`null` for a body that does
 * not plan), or the reason it reads neither.
 */
function nameTarget(
  code: PlanCode,
  at: PlanExpr,
  columns: SourceColumns,
): string | { binding: number | null } | RemoteReason {
  const { ops } = code;
  const identifier = nameIdentifier(code, at);
  if (ops[at + 2] === READS_BINDING && readsBinding(code, at, columns)) {
    const body = ops[at + 3]!;
    return { binding: body === -1 ? null : body };
  }
  const ref = resolveColumn(columns, identifier);
  if (typeof ref !== 'string' || ops[at + 2] !== READS_SHADOWED) {
    return ref;
  }
  const projects = ops[at + 3]!;
  return projects !== -1 &&
    resolveColumn(columns, code.values[projects] as string | readonly string[]) === ref
    ? ref
    : {
        keyword: 'shadowed_column',
        reason: `the column "${lastPart(identifier)}" is shadowed by a SELECT alias of another value`,
      };
}

/**
 * Whether the name at `at` of `code` reads a scalar WITH binding over
 * `columns`: an enclosing binding is read only when no source column has its
 * name.
 */
function readsBinding(code: PlanCode, at: PlanExpr, columns: SourceColumns): boolean {
  const { ops } = code;
  return (
    ops[at + 2] === READS_BINDING &&
    (ops[at + 4] === 0 || columnsNamed(columns, lastPart(nameIdentifier(code, at))) === 0)
  );
}

/** The ref of the column `identifier` names in `columns`, refusing ambiguous and missing names. */
function resolveColumn(
  columns: SourceColumns,
  identifier: string | readonly string[],
): string | RemoteReason {
  const qualified = typeof identifier !== 'string' && identifier.length > 1;
  const path = typeof identifier === 'string' ? identifier : identifier.join('.');
  if (typeof identifier !== 'string' && identifier.length > 2) {
    return {
      keyword: 'nested_column_path',
      reason: `a nested column path "${path}" is not supported in memory`,
    };
  }
  const name = lastPart(identifier);
  const qualifier = qualified ? identifier[0]! : null;
  if (qualified && 'table' in columns && columns.table.qualifier === null) {
    return {
      keyword: 'unqualifiable_column',
      reason: `qualified column "${path}" but the source has no name to qualify with`,
    };
  }
  let ref: string | null = null;
  if ('table' in columns) {
    const { schema, qualifier: own } = columns.table;
    if ((qualifier === null || qualifier === own) && schema.has(name)) {
      ref = name;
    }
  } else {
    for (const column of columns.join.columns) {
      if (column.name === name && (qualifier === null || column.qualifier === qualifier)) {
        if (ref !== null) {
          return { keyword: 'ambiguous_column', reason: `ambiguous column "${path}"` };
        }
        ref = column.ref;
      }
    }
  }
  return (
    ref ?? {
      keyword: 'unknown_column',
      reason: qualified
        ? `qualified column "${path}" does not match the FROM source`
        : `column "${name}" does not exist on the FROM source`,
    }
  );
}

/** The number of columns named `name` in `columns`, under any qualifier. */
function columnsNamed(columns: SourceColumns, name: string): number {
  if ('table' in columns) {
    return columns.table.schema.has(name) ? 1 : 0;
  }
  let count = 0;
  for (const column of columns.join.columns) {
    if (column.name === name) {
      count++;
    }
  }
  return count;
}

/** The scalar type of the column `ref` of `columns`, or `undefined` for an opaque column. */
function columnType(columns: SourceColumns, ref: string): InMemoryValueType | undefined {
  if ('table' in columns) {
    return columns.table.schema.type(ref);
  }
  const { columns: list, types } = columns.join;
  for (let index = 0; index < list.length; index++) {
    if (list[index]!.ref === ref) {
      return types === null ? list[index]!.type : types[index];
    }
  }
  return undefined;
}

/**
 * The output columns of a join, collected side by side: each side's
 * columns in source order, read by the ref `__join_<i>`, with the type an
 * unmatched row of an outer join gives them.
 */
class JoinColumns {
  readonly #rules: InMemoryTypeRules;
  readonly #settings: InMemoryRuleSettings;
  readonly columns: InMemoryJoinColumn[] = [];
  /** The type of each column before outer extension, which the ON condition reads. */
  readonly inputTypes: (InMemoryValueType | undefined)[] = [];
  /** The ref of each column in its side. */
  readonly sideRefs: string[] = [];

  constructor(rules: InMemoryTypeRules, settings: InMemoryRuleSettings) {
    this.#rules = rules;
    this.#settings = settings;
  }

  /** Adds the columns of one side, `extended` with nulls for unmatched rows, or refuses one. */
  add(side: SourceColumns, extended: boolean): TypingRefusal | null {
    if ('table' in side) {
      const { schema, qualifier } = side.table;
      for (const name of schema.names()) {
        const type = schema.type(name);
        const refusal = this.#add(
          true,
          name,
          qualifier,
          name,
          type,
          type === undefined ? schema.opaqueTypeId(name) : undefined,
          extended,
        );
        if (refusal !== null) {
          return refusal;
        }
      }
      return null;
    }
    for (const column of side.join.columns) {
      const refusal = this.#add(
        false,
        column.name,
        column.qualifier,
        column.ref,
        column.type,
        column.arrow_type_id,
        extended,
      );
      if (refusal !== null) {
        return refusal;
      }
    }
    return null;
  }

  /**
   * Adds one column. An opaque column (a list, a decimal, any type without
   * a scalar mapping) is read only by an identifier projection. Inner joins
   * never surface unmatched cells. Outer joins ask the dialect, with the
   * source column's Arrow type-id, for the value of an unmatched cell, and
   * refuse a column the dialect has no value for. The keys keep the order
   * of the side's own column bindings, which the plan's encoding reads.
   */
  #add(
    table: boolean,
    name: string,
    qualifier: string | null,
    sideRef: string,
    type: InMemoryValueType | undefined,
    arrowTypeId: number | undefined,
    extended: boolean,
  ): TypingRefusal | null {
    const ref = `__join_${this.columns.length}`;
    this.sideRefs.push(sideRef);
    this.inputTypes.push(type);
    if (type === undefined) {
      const opaque = extended ? this.#rules.joinOpaqueExtension(arrowTypeId) : { value: null };
      if (opaque === undefined) {
        return new TypingRefusal(JOIN_UNMATCHED_SEMANTICS);
      }
      const unmatched = opaque.value;
      this.columns.push(
        table
          ? { name, ref, qualifier, type, arrow_type_id: arrowTypeId, unmatched }
          : { name, qualifier, ref, type, arrow_type_id: arrowTypeId, unmatched },
      );
      return null;
    }
    const extension = extended
      ? this.#rules.joinNullExtension(type, this.#settings)
      : { type, value: null };
    if (extension === undefined) {
      return new TypingRefusal(JOIN_UNMATCHED_SEMANTICS);
    }
    const unmatched = extension.value;
    this.columns.push(
      table
        ? { name, ref, qualifier, type: extension.type, unmatched }
        : { name, qualifier, ref, type: extension.type, unmatched },
    );
    return null;
  }
}

/** The number of columns of `columns`. */
function columnCount(columns: SourceColumns): number {
  return 'table' in columns ? columns.table.schema.names().size : columns.join.columns.length;
}

/** Projects every column of `columns` as itself, with its type in `types`, or refuses a duplicate name. */
function projectStar(
  projected: { source: string; output: string }[],
  types: (InMemoryValueType | undefined)[],
  columns: SourceColumns,
): TypingRefusal | null {
  if ('table' in columns) {
    const { schema } = columns.table;
    for (const name of schema.names()) {
      types.push(schema.type(name));
      const refusal = project(projected, name, name);
      if (refusal !== null) {
        return refusal;
      }
    }
    return null;
  }
  for (const column of columns.join.columns) {
    types.push(column.type);
    const refusal = project(projected, column.ref, column.name);
    if (refusal !== null) {
      return refusal;
    }
  }
  return null;
}

/** Whether a qualifier of a column of `right` qualifies a column of `left`. */
function sharesQualifier(left: SourceColumns, right: SourceColumns): boolean {
  const qualifiers: string[] = [];
  forEachQualifier(left, (qualifier) => {
    if (!qualifiers.includes(qualifier)) {
      qualifiers.push(qualifier);
    }
  });
  let shared = false;
  forEachQualifier(right, (qualifier) => {
    shared ||= qualifiers.includes(qualifier);
  });
  return shared;
}

/** Calls `visit` with the qualifier of each qualified column of `columns`. */
function forEachQualifier(columns: SourceColumns, visit: (qualifier: string) => void): void {
  if ('table' in columns) {
    const { schema, qualifier } = columns.table;
    if (qualifier !== null && schema.names().size > 0) {
      visit(qualifier);
    }
    return;
  }
  for (const { qualifier } of columns.join.columns) {
    if (qualifier !== null) {
      visit(qualifier);
    }
  }
}

/**
 * Appends the projection of `source` as `output` to `columns`, or refuses
 * an output name that an earlier column has.
 */
function project(
  columns: { source: string; output: string }[],
  source: string,
  output: string,
): TypingRefusal | null {
  for (const column of columns) {
    if (column.output === output) {
      return new TypingRefusal({
        keyword: 'duplicate_output_name',
        reason: `duplicate output column name "${output}" is not supported in memory`,
      });
    }
  }
  columns.push({ source, output });
  return null;
}

/**
 * The column an ORDER BY name sorts by: the projected column of an output
 * with its name, or the source column it names, which the executor must
 * order with the database's precision.
 */
function orderByColumn(
  code: PlanCode,
  name: PlanExpr,
  projected: readonly { source: string; output: string }[],
  columns: SourceColumns,
): string | TypingRefusal {
  const output = unqualifiedName(nameIdentifier(code, name));
  let column =
    output === undefined ? undefined : projected.find((item) => item.output === output)?.source;
  if (column === undefined) {
    const target = nameTarget(code, name, columns);
    if (typeof target !== 'string') {
      return new TypingRefusal(
        'binding' in target
          ? {
              keyword: 'order_by_scalar_with',
              reason: 'ORDER BY a scalar WITH binding is not supported in memory',
            }
          : target,
      );
    }
    column = target;
  }
  if ('table' in columns && columns.table.schema.unorderable(column)) {
    return new TypingRefusal({
      keyword: 'order_by_type',
      reason:
        `ORDER BY column "${column}" has a type the in-memory executor cannot order faithfully ` +
        `(Decimal precision is lost via Number coercion); the query will be sent to the database`,
    });
  }
  return column;
}

/**
 * The schema of a select's projected `columns`, typed as `types` gives them
 * by index: an output reading an unorderable source column is unorderable.
 */
function projectedSchema(
  columns: readonly { source: string; output: string }[],
  types: readonly (InMemoryValueType | undefined)[],
  source: SourceColumns,
): InMemoryTableColumns {
  const names = new Set<string>();
  const unorderable = new Set<string>();
  const scalarTypes = new Map<string, InMemoryValueType>();
  const sourceTable = 'table' in source ? source.table.schema : null;
  for (let index = 0; index < columns.length; index++) {
    const { source: column, output } = columns[index]!;
    names.add(output);
    if (sourceTable?.unorderable(column) === true) {
      unorderable.add(output);
    }
    const type = types[index];
    if (type !== undefined) {
      scalarTypes.set(output, type);
    }
  }
  return new InMemoryTableColumns({ columns: names, unorderable, scalar_types: scalarTypes });
}

/**
 * Returns a refusal when ORDER BY would sort a map or list cell by its string
 * form, which differs from the database order. Returns `null` for other types.
 */
function sortTypeRefusal(type: InMemoryValueType | undefined): TypingRefusal | null {
  if (type === undefined) {
    return null;
  }
  if ('map' in type.value) {
    return new TypingRefusal(ORDER_BY_MAP);
  }
  return 'list' in type.value ? new TypingRefusal(ORDER_BY_LIST) : null;
}

/** Appends the sort and the slice of a select, when it has them. */
function pushOrdering(
  operations: InMemoryTableOperation[],
  sorts: readonly InMemoryOrderByItem[],
  strings: 'utf8' | 'utf16',
  slice: UntypedSlice | null,
): void {
  if (sorts.length > 0) {
    operations.push({ sort: { items: sorts, strings } });
  }
  if (slice !== null) {
    operations.push({ slice });
  }
}

/**
 * The equality keys of the typed ON `predicate` of a join whose output
 * columns are `columns`, the first `leftCount` of them from the left side,
 * by the refs `sideRefs` of the sides. `undefined` when a key's types,
 * `inputTypes` by column index, do not hash as the dialect compares them.
 */
function joinKeys(
  predicate: InMemoryExpression,
  leftCount: number,
  columns: readonly InMemoryJoinColumn[],
  inputTypes: readonly (InMemoryValueType | undefined)[],
  sideRefs: readonly string[],
  rules: InMemoryTypeRules,
): { left: string; right: string; nulls_equal: boolean }[] | undefined {
  const keys: { left: string; right: string; nulls_equal: boolean }[] = [];
  let unsupported = false;
  collect(predicate);
  return unsupported ? undefined : keys;

  function collect(expression: InMemoryExpression): void {
    if ('and' in expression) {
      collect(expression.and.left);
      collect(expression.and.right);
    } else if (
      'compare' in expression &&
      (expression.compare.operator === 'equal' || expression.compare.operator === 'not_distinct')
    ) {
      const { left, right } = expression.compare;
      if (!('column' in left) || !('column' in right)) {
        return;
      }
      let a = columns.findIndex(({ ref }) => ref === left.column.ref);
      let b = columns.findIndex(({ ref }) => ref === right.column.ref);
      if (a >= leftCount && b < leftCount) {
        [a, b] = [b, a];
      }
      if (a < 0 || a >= leftCount || b < leftCount) {
        return;
      }
      const aType = inputTypes[a]!;
      const bType = inputTypes[b]!;
      // ClickHouse join keys require a common physical type; unsupported coercions remain remote.
      if (
        scalarType(aType) === 'null' ||
        !rules.joinKey(aType) ||
        JSON.stringify(aType.value) !== JSON.stringify(bType.value)
      ) {
        unsupported = true;
        return;
      }
      keys.push({
        nulls_equal: expression.compare.operator === 'not_distinct',
        left: sideRefs[a]!,
        right: sideRefs[b]!,
      });
    }
  }
}
