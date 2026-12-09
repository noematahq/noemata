import { describe, expect, it } from 'vitest';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { ComposedStatement } from '@noemata/sql/composed_statement.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { q, type QueryBuilder, type QueryNode } from '@noemata/sql/query_node.ts';
import type { QueryTemplate } from '@noemata/sql/query_template.ts';
import type { SlotTypes } from '@noemata/sql/query_template_slot.ts';
import { entriesKeepingAST } from '@noemata/sql/testing/kept_ast_entries.ts';
import { clickhouseDialect } from './dialect.ts';
import { printAST } from './print_ast.ts';

const SEED = 0x5eed_a57;
const STATEMENTS = 320;

/** A deterministic generator of numbers in `[0, 1)` (mulberry32). */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** SQL text of a leaf, with the value of each placeholder that has one on the leaf. */
interface TextSpec {
  text: string;
  values?: Record<string, number>;
}

/** A level scope that renames `names` with `suffix`. */
interface ScopeSpec {
  suffix: string;
  names: string[];
}

type ExpressionSpec =
  | { ident: string }
  | { number: number }
  | { string: string }
  | { param: number }
  | { placeholder: string }
  | { leaf: TextSpec }
  | { binary: [string, ExpressionSpec, ExpressionSpec] }
  | { call: [string, ExpressionSpec[]] }
  | { case: [ExpressionSpec, ExpressionSpec, ExpressionSpec] }
  | { windowed: [ExpressionSpec, string] }
  | { scaled: [ExpressionSpec, number, string] }
  | { squared: [ExpressionSpec, number] }
  | { tagged: ExpressionSpec }
  | { stored: ExpressionSpec }
  | { hashed: ExpressionSpec }
  | { subquery: StatementSpec };

type RelationSpec =
  | { table: string }
  | { relationLeaf: TextSpec }
  | { aliased: [RelationSpec, string] }
  | { derived: StatementSpec }
  | { cross: [RelationSpec, RelationSpec] };

type StatementSpec =
  | {
      select: {
        items: ExpressionSpec[];
        from?: RelationSpec;
        where?: ExpressionSpec;
        scope?: ScopeSpec;
      };
    }
  | { set: [string, StatementSpec, StatementSpec] }
  | { statementLeaf: TextSpec; scope?: ScopeSpec };

/** A text and the placeholders of it that a leaf can hold a value for. */
type TextChoice = readonly [text: string, ...valued: string[]];

const EXPRESSION_TEXTS: readonly TextChoice[] = [
  ['lower(a)'],
  ['x + 1'],
  ['p OR q'],
  ["concat('{', a)"],
  ['x = {_n:String}'],
  ['ts >= {_w:Int64} AND s = {_n:String}'],
  ['y > {low:Int64}', 'low'],
  ['f({v:Int64}, {w:Int64})', 'v', 'w'],
  ['{low:Int64} > length({_n:String})', 'low'],
  // Text that does not parse.
  ['a +'],
  ["'{' +"],
  ['x > {low:Int64} AND {_n:String} =', 'low'],
  ['f({v:Int64}, {w:Int64}) +', 'v', 'w'],
  // A placeholder with the name of a position.
  ['z = {qp1:Int64}'],
];
/** Calls that a window reads the name and the arguments of. */
const CALL_TEXTS: readonly TextChoice[] = [
  ['sum(a)'],
  ['sum(a + {low:Int64})', 'low'],
  ['sumIf(a, s = {_n:String})'],
];
const RELATION_TEXTS: readonly TextChoice[] = [
  ['db.events'],
  ['numbers({low:Int64})', 'low'],
  ['t FINAL SAMPLE'],
];
const STATEMENT_TEXTS: readonly TextChoice[] = [
  ['SELECT 1 UNION ALL SELECT 2'],
  ['SELECT {n:Int64} AS n', 'n'],
  ['SELECT a FROM t WHERE s = {_n:String} AND a > {low:Int64}', 'low'],
  ['SELECT {n:Int64} FROM', 'n'],
];
const OPERATORS = ['add', 'multiply', 'equal', 'greater_than', 'and', 'or', 'concatenate'];
const SET_OPERATORS = ['union', 'except', 'intersect'];
const SCOPE_NAMES = ['_n', '_w', 'low'];

/** Generates the specifications of statements from one sequence of numbers. */
class SpecGenerator {
  readonly #next: () => number;

  constructor(seed: number) {
    this.#next = generator(seed);
  }

  int(below: number): number {
    return Math.floor(this.#next() * below);
  }

  chance(probability: number): boolean {
    return this.#next() < probability;
  }

  pick<T>(choices: readonly T[]): T {
    return choices[this.int(choices.length)]!;
  }

  text(choices: readonly TextChoice[]): TextSpec {
    const [text, ...valued] = this.pick(choices);
    const values: Record<string, number> = {};
    for (const name of valued) {
      if (this.chance(0.6)) {
        values[name] = this.int(100);
      }
    }
    return Object.keys(values).length === 0 ? { text } : { text, values };
  }

  scope(): ScopeSpec {
    const names = SCOPE_NAMES.filter(() => this.chance(0.6));
    return { suffix: this.pick(['_1', '_2']), names: names.length === 0 ? ['_n'] : names };
  }

  expression(depth: number): ExpressionSpec {
    const roll = this.int(depth <= 0 ? 10 : 24);
    switch (roll) {
      case 0:
      case 1:
        return { ident: this.pick(['a', 'c', 'd']) };
      case 2:
        return { number: this.int(5) };
      case 3:
        return { string: this.pick(['high', 'low']) };
      case 4:
        return { param: this.int(100) };
      case 5:
        return { placeholder: this.pick(['_n', '_w', 'other']) };
      case 6:
      case 7:
      case 8:
      case 9:
        return { leaf: this.text(EXPRESSION_TEXTS) };
      case 10:
      case 11:
      case 12:
      case 13:
        return {
          binary: [this.pick(OPERATORS), this.expression(depth - 1), this.expression(depth - 1)],
        };
      case 14:
      case 15:
        return {
          call: [
            this.pick(['f', 'g']),
            Array.from({ length: 1 + this.int(2) }, () => this.expression(depth - 1)),
          ],
        };
      case 16:
        return {
          case: [
            this.expression(depth - 1),
            this.expression(depth - 1),
            this.expression(depth - 1),
          ],
        };
      case 17:
      case 18:
        return {
          windowed: [
            this.chance(0.7)
              ? { leaf: this.text(CALL_TEXTS) }
              : { call: ['max', [this.expression(depth - 1)]] },
            this.pick(['a', 'c']),
          ],
        };
      case 19:
        return this.chance(0.5)
          ? { scaled: [this.expression(depth - 1), this.int(5), this.pick(['x', "it's"])] }
          : { squared: [this.expression(depth - 1), this.int(5)] };
      case 20:
        return { tagged: this.expression(depth - 1) };
      case 21:
        return { stored: this.expression(depth - 1) };
      case 22:
        return { hashed: this.expression(depth - 1) };
      default:
        return { subquery: this.select(depth - 1) };
    }
  }

  relation(depth: number): RelationSpec {
    const roll = this.int(depth <= 0 ? 4 : 8);
    switch (roll) {
      case 0:
      case 1:
        return { table: this.pick(['t', 'u']) };
      case 2:
        return { relationLeaf: this.text(RELATION_TEXTS) };
      case 3:
        // A text relation under an alias is read by its fields.
        return { aliased: [{ relationLeaf: this.text(RELATION_TEXTS.slice(0, 2)) }, 'e'] };
      case 4:
      case 5:
        return { derived: this.statement(depth - 1) };
      case 6:
        return { aliased: [{ derived: this.select(depth - 1) }, 's'] };
      default:
        return { cross: [this.relation(depth - 1), this.relation(0)] };
    }
  }

  select(depth: number): StatementSpec {
    return {
      select: {
        items: Array.from({ length: 1 + this.int(3) }, () => this.expression(depth)),
        ...(this.chance(0.85) && { from: this.relation(depth) }),
        ...(this.chance(0.4) && { where: this.expression(depth) }),
        ...(this.chance(0.35) && { scope: this.scope() }),
      },
    };
  }

  statement(depth: number): StatementSpec {
    const roll = this.int(depth <= 0 ? 8 : 10);
    if (roll < 6) {
      return this.select(depth);
    }
    if (roll < 8) {
      return {
        statementLeaf: this.text(STATEMENT_TEXTS),
        ...(this.chance(0.3) && { scope: this.scope() }),
      };
    }
    return {
      set: [this.pick(SET_OPERATORS), this.statement(depth - 1), this.statement(depth - 1)],
    };
  }
}

const scaled = q.template(
  { value: 'expression', scale: 'number', label: 'string' },
  ({ value, scale, label }, tq) => tq.call('f', [scale, value, label]),
);
const rounded = q.template({ value: 'expression', digits: 'number' }, ({ value, digits }, tq) =>
  tq.call('round', [value, digits]),
);
const squared = q.template({ value: 'expression', digits: 'number' }, ({ value, digits }, tq) =>
  tq.call('abs', [rounded.nest({ value: tq.binary(value, { multiply: {} }, value), digits })]),
);
/** A body with placeholders, which a level scope renames around the composition. */
const tagged = q.template({ value: 'expression' }, ({ value }, tq) =>
  tq.binary(
    tq.binary(value, { equal: {} }, tq.placeholder('_n', 'string')),
    { or: {} },
    tq.binary(value, { greater_than: {} }, tq.placeholder('low', 'int64')),
  ),
);

/** The builders of one build of a specification. */
interface Build {
  b: QueryBuilder;
  /** A template whose body holds a node of a store, so only the table of that store keeps the body. */
  stored: QueryTemplate<SlotTypes, QueryNode>;
}

/** A template whose body holds a node of `cached`, the cached builders of a store. */
function storedTemplate(cached: QueryBuilder): Build['stored'] {
  return q.template({ value: 'expression' }, ({ value }, tq) =>
    tq.call('g', [value, cached.ident('k')]),
  ) as unknown as Build['stored'];
}

function textLeaf({ text, values }: TextSpec): string | { sql: string; parameters: object } {
  return values === undefined ? text : { sql: text, parameters: values };
}

function context(scope: ScopeSpec | undefined): { parameters: ScopeSpec } | undefined {
  return scope === undefined ? undefined : { parameters: scope };
}

function expression(spec: ExpressionSpec, build: Build): QueryNode {
  const { b } = build;
  const child = (of: ExpressionSpec) => expression(of, build) as never;
  if ('ident' in spec) {
    return b.ident(spec.ident);
  }
  if ('number' in spec) {
    return b.number(spec.number);
  }
  if ('string' in spec) {
    return b.string(spec.string);
  }
  if ('param' in spec) {
    // No table stores a node with a value.
    return q.uncached.param(undefined, spec.param, 'int64');
  }
  if ('placeholder' in spec) {
    return b.placeholder(spec.placeholder, 'string');
  }
  if ('leaf' in spec) {
    return b.syntax.expression(textLeaf(spec.leaf) as never);
  }
  if ('binary' in spec) {
    const [operator, left, right] = spec.binary;
    return b.binary(child(left), { [operator]: {} } as never, child(right));
  }
  if ('call' in spec) {
    return b.call(spec.call[0], spec.call[1].map(child));
  }
  if ('case' in spec) {
    const [when, then, otherwise] = spec.case;
    return b.case({ branches: [{ when: child(when), then: child(then) }], else: child(otherwise) });
  }
  if ('windowed' in spec) {
    const [call, partition] = spec.windowed;
    return b.over(
      child(call),
      b.windowSpecification({
        partition_by: [b.ident(partition)],
        order_by: [b.sort(b.ident('d'), { direction: { desc: {} } })],
      }),
    );
  }
  if ('scaled' in spec) {
    const [value, scale, label] = spec.scaled;
    return scaled.bind({ value: child(value), scale: b.number(scale), label: b.string(label) });
  }
  if ('squared' in spec) {
    return squared.bind({ value: child(spec.squared[0]), digits: b.number(spec.squared[1]) });
  }
  if ('tagged' in spec) {
    return tagged.bind({ value: child(spec.tagged) });
  }
  if ('stored' in spec) {
    return build.stored.invoke([child(spec.stored)]) as QueryNode;
  }
  if ('hashed' in spec) {
    return b.macro({ sha256_hex: { source: child(spec.hashed) } });
  }
  return b.scalarSubquery(statement(spec.subquery, build) as never);
}

function relation(spec: RelationSpec, build: Build): QueryNode {
  const { b } = build;
  if ('table' in spec) {
    return b.ident(spec.table);
  }
  if ('relationLeaf' in spec) {
    return b.syntax.relation(textLeaf(spec.relationLeaf) as never);
  }
  if ('aliased' in spec) {
    return b.aliasedRelation(
      relation(spec.aliased[0], build) as never,
      b.unqualifiedIdentifier(spec.aliased[1]),
    );
  }
  if ('derived' in spec) {
    return statement(spec.derived, build);
  }
  const [left, right] = spec.cross;
  return b.join({
    cross: { left: relation(left, build) as never, right: relation(right, build) as never },
  });
}

function statement(spec: StatementSpec, build: Build): QueryNode {
  const { b } = build;
  if ('statementLeaf' in spec) {
    return b.syntax.statement(textLeaf(spec.statementLeaf) as never, context(spec.scope));
  }
  if ('set' in spec) {
    const [operator, left, right] = spec.set;
    return b.setOperation({
      operator: { [operator]: {} } as never,
      left: statement(left, build) as never,
      right: statement(right, build) as never,
    });
  }
  const { items, from, where, scope } = spec.select;
  return b.select({
    items: items.map((item) => b.selectItem(expression(item, build) as never)),
    from: from === undefined ? undefined : (relation(from, build) as never),
    where: where === undefined ? undefined : (expression(where, build) as never),
    context: context(scope),
  });
}

/** What one composition of a build gives: the statement and what it prints, or the message of the error. */
interface Outcome {
  composed: ComposedStatement | undefined;
  /** The printed text with its placeholders and values, or the error. */
  printed: string;
  sql: string | undefined;
  /** The positions whose value the tree holds. */
  values: number;
}

interface ComposeOptions {
  region: ASTRegion;
  interning: QueryInterningTable;
  levels: boolean;
  parameters: Record<string, unknown> | undefined;
}

function compose(node: QueryNode, { region, interning, levels, parameters }: ComposeOptions) {
  let composed: ComposedStatement | undefined;
  try {
    composed = clickhouseDialect.ast(node, {
      region,
      levels,
      parameters,
      interning,
    });
    const printed = printAST(composed.statement, { pretty: false });
    return {
      composed,
      printed: JSON.stringify([
        printed.sql,
        printed.parameters,
        printed.placeholders?.map(({ name }) => name),
        composed.statement.parameters,
        composed.holes,
      ]),
      sql: printed.sql,
      values: composed.holes.filter((hole) => 'constant' in hole).length,
    } satisfies Outcome;
  } catch (error) {
    composed?.[Symbol.dispose]();
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { composed: undefined, printed: message, sql: undefined, values: 0 } satisfies Outcome;
  }
}

/** How `other` differs from `reference`, which composes the same specification, or `undefined`. */
function difference(reference: Outcome, other: Outcome): string | undefined {
  if (reference.printed !== other.printed) {
    return `prints ${other.printed}, not ${reference.printed}`;
  }
  if (reference.composed === undefined || other.composed === undefined) {
    return undefined;
  }
  const [expected, actual] = [reference.composed.statement.root, other.composed.statement.root];
  return expected.hashEquals(actual)
    ? undefined
    : `has the hash ${actual.hash}, not ${expected.hash}, for ${reference.sql}`;
}

/** The first value in `spec` that `mutate` changes, searched in depth; whether one was changed. */
function mutateFirst(spec: unknown, mutate: (value: Record<string, unknown>) => boolean): boolean {
  if (typeof spec !== 'object' || spec === null) {
    return false;
  }
  if (!Array.isArray(spec) && mutate(spec as Record<string, unknown>)) {
    return true;
  }
  return Object.values(spec).some((value) => mutateFirst(value, mutate));
}

/** How many times each form that the generator must cover occurs in the specifications. */
function emptyForms() {
  return {
    /** A text leaf that parses, with a value on the leaf. */
    leafWithValue: 0,
    /** A text leaf that does not parse, with a value on the leaf. */
    unparsedWithValue: 0,
    statementLeaf: 0,
    statementLeafWithValue: 0,
    relationLeaf: 0,
    /** A level scope that renames names: on a select or on a statement leaf. */
    scope: 0,
    /** Partial reads of a leaf: a windowed text call and a text relation under an alias. */
    windowedLeaf: 0,
    aliasedLeaf: 0,
    /** Invocations of templates whose body the process table keeps, and of the one a store keeps. */
    processTemplate: 0,
    storeTemplate: 0,
    /** A statement below a statement: a scalar subquery, a derived table, an arm of a set operation. */
    nested: 0,
  };
}

const UNPARSED = /(\+|=|FROM)$/;

/** Counts the forms of `spec` into `forms`. */
function countForms(spec: unknown, forms: ReturnType<typeof emptyForms>): void {
  if (typeof spec !== 'object' || spec === null) {
    return;
  }
  const value = spec as Record<string, unknown>;
  const valued = (text: unknown) => (text as TextSpec).values !== undefined;
  if ('leaf' in value && valued(value.leaf)) {
    forms[UNPARSED.test((value.leaf as TextSpec).text) ? 'unparsedWithValue' : 'leafWithValue']++;
  }
  if ('statementLeaf' in value) {
    forms.statementLeaf++;
    forms.statementLeafWithValue += valued(value.statementLeaf) ? 1 : 0;
  }
  forms.relationLeaf += 'relationLeaf' in value ? 1 : 0;
  forms.scope += 'scope' in value ? 1 : 0;
  forms.windowedLeaf += 'windowed' in value && 'leaf' in (value.windowed as object[])[0]! ? 1 : 0;
  forms.aliasedLeaf +=
    'aliased' in value && 'relationLeaf' in (value.aliased as object[])[0]! ? 1 : 0;
  forms.processTemplate += ['scaled', 'squared', 'tagged', 'hashed'].some((key) => key in value)
    ? 1
    : 0;
  forms.storeTemplate += 'stored' in value ? 1 : 0;
  forms.nested += ['subquery', 'derived', 'set'].some((key) => key in value) ? 1 : 0;
  for (const child of Object.values(value)) {
    countForms(child, forms);
  }
}

/** A copy of `spec` in which the first binary operation has another operator, or `undefined`. */
function withOtherOperator(spec: StatementSpec): StatementSpec | undefined {
  const copy = structuredClone(spec);
  return mutateFirst(copy, (value) => {
    if (!('binary' in value)) {
      return false;
    }
    const binary = value.binary as [string, ...unknown[]];
    binary[0] = OPERATORS[(OPERATORS.indexOf(binary[0]) + 1) % OPERATORS.length]!;
    return true;
  })
    ? copy
    : undefined;
}

/** A copy of `spec` in which the first placeholder named `_n` has the name `_m`, or `undefined`. */
function withOtherPlaceholder(spec: StatementSpec): StatementSpec | undefined {
  const copy = structuredClone(spec);
  return mutateFirst(copy, (value) => {
    if (value.placeholder === '_n') {
      value.placeholder = '_m';
      return true;
    }
    if (typeof value.text === 'string' && value.text.includes('{_n:')) {
      value.text = value.text.replaceAll('{_n:', '{_m:');
      return true;
    }
    return false;
  })
    ? copy
    : undefined;
}

/**
 * The text of `spec` built from uncached nodes, and whether each other build
 * prints that text with the same structural hash: interned nodes at the
 * composition that writes their fragments, at the next one, which
 * references them, and after a release of the store dropped them.
 */
function builds(spec: StatementSpec): { sql: string | undefined; same: boolean[] } {
  using store = q.table();
  using region = ASTRegion.create(false);
  const stored = storedTemplate(store.cached);
  const node = statement(spec, { b: store.cached, stored });
  const open: Outcome[] = [];
  const composeWith = (of: QueryNode, interning: QueryInterningTable) => {
    const outcome = compose(of, { region, interning, levels: false, parameters: undefined });
    open.push(outcome);
    return outcome;
  };
  try {
    const reference = composeWith(statement(spec, { b: q.uncached, stored }), q.process);
    const same = [composeWith(node, store), composeWith(node, store)];
    store.release(store.mark());
    same.push(composeWith(node, store));
    return {
      sql: reference.sql,
      same: same.map((other) => difference(reference, other) === undefined),
    };
  } finally {
    for (const { composed } of open) {
      composed?.[Symbol.dispose]();
    }
  }
}

/** The structural hash of `spec` built from uncached nodes, with `parameters` given beside the statement. */
function hashOf(spec: StatementSpec, parameters?: Record<string, unknown>): string {
  using store = q.table();
  using region = ASTRegion.create(false);
  const node = statement(spec, { b: q.uncached, stored: storedTemplate(store.cached) });
  using composed = clickhouseDialect.ast(node, {
    region,
    levels: false,
    parameters,
    interning: q.process,
  });
  return composed.statement.root.hash;
}

describe('the structural hash of a statement', () => {
  const select = (item: ExpressionSpec, scope?: ScopeSpec): StatementSpec => ({
    select: { items: [item], from: { table: 't' }, ...(scope !== undefined && { scope }) },
  });
  const renaming = (suffix: string): ScopeSpec => ({ suffix, names: ['_n'] });

  it('does not depend on whether a text leaf that binds names keeps its fragment', () => {
    const cases: Record<string, StatementSpec> = {
      valueOnLeaf: select({ leaf: { text: 'y > {low:Int64}', values: { low: 3 } } }),
      renamedPlaceholder: select({ leaf: { text: 'x = {_n:String}' } }, renaming('_1')),
      unparsedWithValue: select({
        leaf: { text: 'x > {low:Int64} AND {_n:String} =', values: { low: 3 } },
      }),
      statementLeafWithValue: {
        statementLeaf: { text: 'SELECT {n:Int64} AS n', values: { n: 5 } },
      },
      renamedInClosedNode: select(
        { call: ['f', [{ placeholder: '_n' }, { leaf: { text: 'x = {_n:String}' } }]] },
        renaming('_2'),
      ),
      renamedTemplateBody: select({ tagged: { ident: 'a' } }, renaming('_1')),
      // The scope gives the placeholder the name of a position, and the root binds that name to a hole.
      renamedToPositionName: {
        select: {
          items: [{ param: 5 }, { leaf: { text: 'x = {q:Int64}' } }],
          scope: { suffix: 'p0', names: ['q', 'r'] },
        },
      },
    };
    const same = [true, true, true];
    expect(
      Object.fromEntries(Object.entries(cases).map(([name, spec]) => [name, builds(spec)])),
    ).toEqual({
      valueOnLeaf: { sql: 'SELECT y > {qp0:Int64} FROM t', same },
      renamedPlaceholder: { sql: 'SELECT x = {qp0:String} FROM t', same },
      unparsedWithValue: { sql: 'SELECT x > {qp0:Int64} AND {qp1:String} = FROM t', same },
      statementLeafWithValue: { sql: 'SELECT {qp0:Int64} AS n', same },
      renamedInClosedNode: { sql: 'SELECT f({qp0:String}, x = {qp0:String}) FROM t', same },
      renamedTemplateBody: { sql: 'SELECT a = {qp0:String} OR a > {qp1:Int64} FROM t', same },
      renamedToPositionName: { sql: 'SELECT {qp0:Int64}, x = {qp1:Int64}', same },
    });
  });

  it('does not depend on which table keeps a template body that nests the body of another store', () => {
    using first = q.table();
    using second = q.table();
    using region = ASTRegion.create(false);
    const u = q.uncached;
    const inner = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('g', [value, second.cached.ident('k')]),
    );
    const outer = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('w', [inner.nest({ value }), first.cached.ident('j')]),
    );
    const node = u.select({
      items: [
        u.selectItem(outer.bind({ value: u.ident('a') })),
        u.selectItem(inner.bind({ value: u.ident('c') })),
      ],
      from: u.ident('t'),
    });
    const keeper = (template: typeof inner) => {
      const kept = template.keptBody('clickhouse')?.fragment.region;
      return kept === undefined ? 'none' : kept === first.astRegion ? 'first' : 'second';
    };
    const options = (interning: QueryInterningTable) => ({
      region,
      levels: false,
      parameters: undefined,
      interning,
    });
    // The table of `second` keeps the inner body, which a fragment of `first` cannot reference.
    clickhouseDialect
      .ast(
        u.select({ items: [u.selectItem(inner.bind({ value: u.ident('c') }))] }),
        options(second),
      )
      [Symbol.dispose]();
    const composed = [q.process, first, first, second, first].map((interning) => {
      using statement = clickhouseDialect.ast(node, options(interning));
      return {
        sql: printAST(statement.statement, { pretty: false }).sql,
        hash: statement.statement.root.hash,
        keepers: [keeper(inner), keeper(outer)],
      };
    });
    expect({
      texts: [...new Set(composed.map(({ sql }) => sql))],
      hashes: new Set(composed.map(({ hash }) => hash)).size,
      keepers: composed.map(({ keepers }) => keepers),
    }).toEqual({
      texts: ['SELECT w(g(a, k), j), g(c, k) FROM t'],
      hashes: 1,
      // The table of `first` does not keep the outer body: its fragment would hold the inner body as its own records.
      keepers: [
        ['second', 'none'],
        ['second', 'none'],
        ['second', 'none'],
        ['second', 'second'],
        ['second', 'second'],
      ],
    });
  });

  it('differs for another operator, another placeholder name and another position of a value', () => {
    const leaf = select({ leaf: { text: 'y > {low:Int64}', values: { low: 3 } } });
    const binary = (operator: string): StatementSpec =>
      select({ binary: [operator, { ident: 'a' }, { leaf: { text: 'x + 1' } }] });
    const named = (text: string, scope?: ScopeSpec) => select({ leaf: { text } }, scope);
    expect({
      sameValueElsewhere:
        hashOf(leaf) === hashOf(select({ leaf: { text: 'y > {low:Int64}', values: { low: 4 } } })),
      operator: hashOf(binary('add')) === hashOf(binary('multiply')),
      placeholderName: hashOf(named('x = {_n:String}')) === hashOf(named('x = {_m:String}')),
      renamedName:
        hashOf(named('x = {_n:String}', renaming('_1'))) ===
        hashOf(named('x = {_n:String}', renaming('_2'))),
      renamedOrNot:
        hashOf(named('x = {_n:String}', renaming('_1'))) === hashOf(named('x = {_n:String}')),
      // A value given beside the statement for a name fills a hole and moves no value of the tree.
      position: hashOf(leaf) === hashOf(leaf, { qp0: 'outside' }),
    }).toEqual({
      // The hash covers positions and names, and no value.
      sameValueElsewhere: true,
      operator: false,
      placeholderName: false,
      renamedName: false,
      renamedOrNot: false,
      position: true,
    });
  });

  it.each([{ levels: false }, { levels: true }])(
    'is the same for uncached nodes, interned nodes and released nodes, with levels: $levels',
    ({ levels }) => {
      const specs = new SpecGenerator(SEED);
      const failures: string[] = [];
      /** The printed text of each structural hash, to find two structures with one hash. */
      const texts = new Map<string, string>();
      const forms = emptyForms();
      const counts = {
        composed: 0,
        refused: 0,
        withValues: 0,
        /** Statements in which a level scope renamed a placeholder. */
        renamed: 0,
        /** Statements that reference a kept fragment of a closed node, and of the body that the store keeps. */
        keptNodes: 0,
        keptBodies: 0,
        otherOperator: 0,
        otherPlaceholder: 0,
      };
      for (let index = 0; index < STATEMENTS; index++) {
        const spec = specs.statement(3);
        countForms(spec, forms);
        using store = q.table();
        using region = ASTRegion.create(false);
        // A kept fragment that referenced a fragment of `region` could not be read from this one.
        using later = ASTRegion.create(false);
        const cached = store.cached;
        const stored = storedTemplate(cached);
        const uncachedBuild: Build = { b: q.uncached, stored };
        const cachedBuild: Build = { b: cached, stored };
        const open: Outcome[] = [];
        const composeWith = (
          node: QueryNode,
          interning: QueryInterningTable,
          parameters?: Record<string, unknown>,
          into = region,
        ) => {
          const outcome = compose(node, { region: into, interning, levels, parameters });
          open.push(outcome);
          return outcome;
        };
        const fail = (build: string, message: string | undefined) => {
          if (message !== undefined) {
            failures.push(`#${index} ${build} ${message}`);
          }
        };
        try {
          const uncachedNode = statement(spec, uncachedBuild);
          const cachedNode = statement(spec, cachedBuild);
          const reference = composeWith(uncachedNode, q.process);
          fail('written by its table', difference(reference, composeWith(cachedNode, store)));
          const keptNodes = entriesKeepingAST(store, 'clickhouse').some((entry) => 'kind' in entry);
          const keptBodies = stored.keptBody('clickhouse') !== undefined;
          fail('kept', difference(reference, composeWith(cachedNode, store, undefined, later)));
          fail('outside the chain', difference(reference, composeWith(cachedNode, q.process)));

          // A value for a name beside the tree fills a hole and leaves the structure as it is.
          const outside = { qp0: 'outside' };
          const filled = composeWith(uncachedNode, q.process, outside);
          fail('kept, filled', difference(filled, composeWith(cachedNode, store, outside)));
          if (
            filled.composed !== undefined &&
            reference.composed !== undefined &&
            !filled.composed.statement.root.hashEquals(reference.composed.statement.root)
          ) {
            failures.push(`#${index} a value beside the tree changes the hash of ${reference.sql}`);
          }
          const structures: [keyof typeof counts, Outcome | undefined][] = [];
          for (const [name, other] of [
            ['otherOperator', withOtherOperator(spec)],
            ['otherPlaceholder', withOtherPlaceholder(spec)],
          ] as const) {
            if (other !== undefined) {
              const changed = composeWith(statement(other, uncachedBuild), q.process);
              fail(name, difference(changed, composeWith(statement(other, cachedBuild), store)));
              structures.push([name, changed]);
            }
          }
          for (const [name, other] of structures) {
            if (other?.composed === undefined || reference.composed === undefined) {
              continue;
            }
            counts[name]++;
            if (other.composed.statement.root.hashEquals(reference.composed.statement.root)) {
              failures.push(`#${index} ${name} has the hash of ${reference.sql}: ${other.sql}`);
            }
          }

          store.release(store.mark());
          fail('released', difference(reference, composeWith(cachedNode, store)));
          const rebuilt = statement(spec, cachedBuild);
          fail('built again', difference(reference, composeWith(rebuilt, store)));
          fail('built again, kept', difference(reference, composeWith(rebuilt, store)));

          if (reference.composed === undefined) {
            counts.refused++;
            continue;
          }
          counts.composed++;
          counts.keptNodes += keptNodes ? 1 : 0;
          counts.keptBodies += keptBodies ? 1 : 0;
          counts.withValues += reference.values > 0 ? 1 : 0;
          counts.renamed += reference.composed.holes.some(
            (hole) => 'lookup' in hole && /_[12]$/.test(hole.lookup.name),
          )
            ? 1
            : 0;
          const { hash } = reference.composed.statement.root;
          const known = texts.get(hash);
          if (known !== undefined && known !== reference.sql) {
            failures.push(`#${index} has the hash of ${known}: ${reference.sql}`);
          }
          texts.set(hash, reference.sql!);
        } finally {
          for (const { composed } of open) {
            composed?.[Symbol.dispose]();
          }
        }
      }
      expect({
        failures: failures.slice(0, 5),
        forms,
        // Which nodes keep a fragment is a choice of the composer, so only a lower bound is stated.
        counts: {
          ...counts,
          keptNodes: counts.keptNodes > 100,
          keptBodies: counts.keptBodies > 50,
        },
      }).toEqual({
        failures: [],
        forms: {
          leafWithValue: 129,
          unparsedWithValue: 50,
          statementLeaf: 138,
          statementLeafWithValue: 67,
          relationLeaf: 162,
          scope: 223,
          windowedLeaf: 125,
          aliasedLeaf: 78,
          processTemplate: 203,
          storeTemplate: 85,
          nested: 335,
        },
        counts: {
          composed: STATEMENTS,
          refused: 0,
          withValues: 243,
          renamed: 75,
          keptNodes: true,
          keptBodies: true,
          otherOperator: 146,
          otherPlaceholder: 173,
        },
      });
    },
  );
});
