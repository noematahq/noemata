import { recordQueryTemplate } from '@noemata/telemetry';
import type { ASTFragment } from './ast/ast_fragment.ts';
import type { KeptASTTemplate, KeptBodyAST, KeptBodyField, KeptBodyValue } from './ast/kept_ast.ts';
import { KeptByOtherDialectError } from './kept_by_other_dialect_error.ts';
import type { SQLDialect } from './sql_dialect.ts';
import {
  isQueryNode,
  isStructuralLevelContext,
  q,
  QueryMeasureNode,
  type MakeNode,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryNode,
  type QueryIdentifierNode,
  type QueryLiteralNode,
  type QueryParamNode,
  type QueryIntervalLiteralNode,
  type QueryNativeNode,
  type QueryPlaceholderNode,
  type QuerySyntaxNode,
} from './query_node.ts';
import type { InternedHolder, InternedMark } from './interned_mark.ts';
import { nodeAccounting } from './node_accounting.ts';
import { heldLevel } from './held_level.ts';
import {
  holdsUndeclaredSlot,
  QueryInvocationNode,
  type InvocationParts,
} from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { substituteSlots, substituteSlotsWith, validateTemplateBody } from './substitute_slots.ts';
import { NodeKinds } from './node_kinds.ts';
import { prepareLevels, TemplateLevels } from './compile/template_levels.ts';

/** The name prefix of a level template's level slots, followed by the slot's index. */
const LEVEL_SLOT_PREFIX = '__level_';
import { NodeContext } from './node_context.ts';
import {
  acceptsTemplateValue,
  copySlotTypes,
  createTemplateSlots,
  prepareTemplateArguments,
  type SlotTypes,
  type TemplateSlots,
  type TemplateValue,
  type TemplateArguments,
  type TemplateValues,
  type TemplateInput,
  type TemplateNodeKind,
  type TemplateNodeTypes,
  type SlotBinding,
  type PositionValue,
} from './query_template_slot.ts';

/** The {@link QueryTemplate.id} of the next template. */
let nextTemplateId = 1;

/**
 * The uncached constructors without the syntax leaves. A template body takes
 * a leaf of SQL text from a module constant or from a slot.
 */
type TemplateBuilders = Omit<typeof q.uncached, 'syntax' | 'bind'>;

/** Query constructors available while preparing open syntax. */
export type TemplateQueryFactories = {
  [K in keyof TemplateBuilders]: K extends 'groupingSets' | 'rollup' | 'cube'
    ? TemplateBuilders[K]
    : TemplateBuilders[K] extends (...args: infer A) => infer R
      ? R extends
          | QueryIdentifierNode
          | QueryLiteralNode
          | QueryParamNode
          | QueryIntervalLiteralNode
          | QuerySyntaxNode
          | QueryPlaceholderNode
          | QueryNativeNode
        ? TemplateBuilders[K]
        : R extends QueryNode
          ? TemplateBuilders[K] &
              ((...args: { [I in keyof A]: TemplateInput<A[I]> }) => TemplateInput<R>)
          : TemplateBuilders[K]
      : never;
};

/** The builders of {@link TemplateQueryFactories}, created on first use because `q` imports this module. */
let templateBuilders: TemplateBuilders | undefined;

function templateQueryFactories(): TemplateQueryFactories {
  if (templateBuilders === undefined) {
    const { syntax: _syntax, bind: _bind, ...builders } = q.uncached;
    templateBuilders = builders;
  }
  // Constructors create the same syntax during preparation; only their input types admit slots.
  return templateBuilders as TemplateBuilders & TemplateQueryFactories;
}

/**
 * A prepared body and the slots it declares. An invocation wraps the
 * prepared body with its slot values; readers resolve the slots through the
 * values. Each prepared instance owns its slots.
 */
export class QueryTemplate<S extends SlotTypes, T extends TemplateValue = QueryExpressionNode>
  implements InternedHolder, KeptASTTemplate
{
  readonly #types: S;
  readonly #arguments: ReturnType<typeof prepareTemplateArguments>;
  readonly #instance: QueryTemplateInstance<S, T>;
  /** The prepared body, with its slots in place of values. */
  readonly #body: TemplateInput<T>;
  /** The identity of the definition's slots. */
  readonly #owner: object;
  /** The epoch of the latest `InternedMark` that visited the template; 0 before the first. */
  #marked = 0;
  /**
   * What a dialect keeps on the template for composing its invocations.
   *
   * A kept body (`KeptBodyAST`) is the AST fragment of the prepared body
   * with a hole for each slot it reads. Owner: the interning table that
   * `QueryInterningTable.keepTemplateAST` was called on, whose kept region
   * holds the fragment. Key: the template, for one dialect at a time.
   * Release: `QueryInterningTable.release` drops it when the mark did not
   * visit the template ({@link dropAST}); the process table never releases,
   * so its kept region grows by one body for each distinct template that
   * keeps one there. Those templates are constants of modules; a template
   * that code builds for one query holds a node of a store or is derived,
   * and keeps its body in the table of that store or in no table. A body in
   * a position other than an expression is kept by the table of the
   * statements that read it, which a statement template built for one query
   * needs. The fragment references only fragments that syntaxes and templates in
   * the body keep, which {@link markInterned} passes with the body.
   *
   * The inline state (`InlineBodyAST`) says that the dialect composes the
   * body into each statement ({@link composeInline}). It holds no fragment
   * and stays for the lifetime of the template.
   */
  #ast: KeptBodyField;
  /**
   * A number that no other template of the process has. The key of an
   * invocation writes it in place of the template's body and slot owner, so
   * invocations of two templates with equal bodies have different keys. It
   * holds for one process only.
   */
  readonly id = nextTemplateId++;
  constructor(
    types: S,
    build:
      | ((slots: TemplateSlots<S>, tq: TemplateQueryFactories) => TemplateInput<T>)
      | DerivedBody<S, T>,
    position: TemplatePosition,
  ) {
    if (build instanceof DerivedBody) {
      this.#types = types;
      this.#arguments = build.arguments ?? prepareTemplateArguments(types);
      this.#derived = build.derived;
      this.#owner = build.owner;
      this.#body = build.body;
      this.#instance = new QueryTemplateInstance(this, build.slots);
      return;
    }
    this.#types = copySlotTypes(types);
    this.#arguments = prepareTemplateArguments(this.#types);
    const owner = {};
    const slots = createTemplateSlots(this.#types, owner);
    const body = build(slots, templateQueryFactories());
    // A list body is an array, so that binding it returns the list.
    if (!acceptsTemplateValue(position, body, true) || QueryListNode.is(body)) {
      throw new QueryTemplateError(
        `Invalid template body for ${typeof position === 'string' ? position : 'a list'}.`,
      );
    }
    validateTemplateBody(body, owner);
    this.#body = body;
    this.#owner = owner;
    this.#instance = new QueryTemplateInstance(this, slots);
    this.levels = this.#prepareLevels(body, position);
    recordQueryTemplate('definition');
  }

  /**
   * The nested levels of the prepared body, prepared with the template, which
   * a compile of an invocation binds as level slots; `null` when the body
   * holds none, and for a derived template.
   */
  readonly levels: TemplateLevels | null = null;

  /**
   * Whether the positions of {@link levels} stand for every nested level of
   * the prepared body in an invocation whose context slots hold contexts and
   * whose other arguments hold no level with a context and no slot, which a
   * compile computes with `compute` on the first such invocation. A cache of
   * one value without a key: the answer is equal for every such invocation.
   * The template owns it.
   */
  levelPositionsHold(compute: () => boolean): boolean {
    return (this.#positionsHold ??= compute());
  }
  #positionsHold: boolean | undefined;

  /**
   * Stamps the template with the epoch of `mark` and passes its prepared
   * body and its {@link levels} to the mark. The slot nodes hold no node.
   * Returns at once for a template that the mark stamped.
   */
  markInterned(mark: InternedMark): void {
    if (this.#marked === mark.epoch) {
      return;
    }
    this.#marked = mark.epoch;
    mark.value(this.#body);
    this.levels?.markInterned(mark);
  }

  /** Whether `mark` visited the template. */
  markedIn(mark: InternedMark): boolean {
    return this.#marked === mark.epoch;
  }

  /**
   * The AST fragment of the prepared body that `dialect` keeps on the
   * template, or `undefined` when the template keeps none.
   * @throws KeptByOtherDialectError when the template keeps a fragment of another dialect.
   */
  keptAST(dialect: SQLDialect): ASTFragment | undefined {
    return this.keptBody(dialect)?.fragment;
  }

  /**
   * The fragment of the prepared body that `dialect` keeps on the template,
   * with the slots it holds a hole for, or `undefined` when the template
   * keeps none.
   * @throws KeptByOtherDialectError when the template keeps a fragment of another dialect.
   */
  keptBody(dialect: SQLDialect): KeptBodyAST | undefined {
    const kept = this.#ast;
    if (kept === undefined || 'inline' in kept) {
      return undefined;
    }
    if (kept.dialect !== dialect) {
      throw new KeptByOtherDialectError(kept.dialect, dialect);
    }
    return kept;
  }

  /**
   * Keeps `fragment` on the template: the prepared body with a hole for each
   * slot index of `holes`, in ascending order, in the position of the same
   * index of `kinds` (`KeptBodyAST.kinds`), and the values the body fixes
   * (`KeptBodyAST.values`).
   * `QueryInterningTable.keepTemplateAST` calls it for the table whose kept
   * region holds the fragment.
   * @throws KeptByOtherDialectError when the template keeps a fragment of another dialect.
   */
  keepAST(
    dialect: SQLDialect,
    fragment: ASTFragment,
    holes: readonly number[],
    kinds: readonly number[],
    values: readonly KeptBodyValue[],
  ): void {
    this.keptBody(dialect);
    this.#ast = { dialect, fragment, holes, kinds, values };
  }

  /**
   * Clears the kept AST fragment and returns it. A later reader keeps a new
   * one. The inline state stays ({@link composeInline}).
   */
  dropAST(): ASTFragment | undefined {
    const kept = this.#ast;
    if (kept === undefined || 'inline' in kept) {
      return undefined;
    }
    this.#ast = undefined;
    return kept.fragment;
  }

  /** Whether `dialect` composes the prepared body into each statement that invokes the template. */
  composesInline(dialect: SQLDialect): boolean {
    const kept = this.#ast;
    return kept !== undefined && 'inline' in kept && kept.dialect === dialect;
  }

  /**
   * Records that `dialect` composes the prepared body into each statement
   * that invokes the template, because the body has no fragment with holes
   * in that dialect. The dialect then does not try to write one again.
   * @throws KeptByOtherDialectError when the template keeps a fragment of another dialect.
   */
  composeInline(dialect: SQLDialect): void {
    this.keptBody(dialect);
    this.#ast = { dialect, inline: true };
  }

  /** The {@link levels} of `body`, a prepared body of this template's slots. */
  #prepareLevels(body: TemplateInput<T>, position: TemplatePosition): TemplateLevels | null {
    if (!isQueryNode(body) || (body.kinds & NodeKinds.levelContext) === 0) {
      return null;
    }
    const prepared = prepareLevels(body, this.#owner, Object.keys(this.#types).length);
    if (prepared === null) {
      return null;
    }
    const types: Record<string, SlotTypes[string]> = { ...this.#types };
    const slots: Record<string, QuerySlotNode> = { ...this.#instance.slots };
    for (const slot of prepared.slots) {
      const name = `${LEVEL_SLOT_PREFIX}${slot.body.index}`;
      types[name] = slot.body.types;
      slots[name] = slot;
    }
    const template = new QueryTemplate<SlotTypes, TemplateValue>(
      types,
      new DerivedBody<SlotTypes, TemplateValue>(
        this.#owner,
        slots as TemplateSlots<SlotTypes>,
        prepared.body,
        null,
        false,
      ),
      position,
    );
    return new TemplateLevels(body, template, prepared);
  }

  /**
   * A template that declares this template's slots and has `body`, a level
   * that this template's prepared body holds, as its prepared body, so an
   * invocation of it composes over a body fragment of its own. It lives as
   * long as this template, so it is not {@link derived}. `TemplateLevels`
   * builds one for each level position of a level template.
   */
  levelPart(body: QueryNode): QueryTemplate<S, TemplateValue> {
    return new QueryTemplate<S, TemplateValue>(
      this.#types,
      new DerivedBody<S, TemplateValue>(
        this.#owner,
        this.#instance.slots,
        body,
        this.#arguments,
        false,
      ),
      'statement',
    );
  }

  /**
   * A template over `body`, a tree that holds slots of this template in place
   * of its values, such as the compiled tree of the prepared body. It declares
   * the same slots, so an invocation of it reads the arguments of an
   * invocation of this template, and it shares this template's slot types
   * and argument check.
   */
  derive<U extends TemplateValue>(
    body: TemplateInput<U>,
    position: TemplatePosition,
  ): QueryTemplate<S, U> {
    return new QueryTemplate<S, U>(
      this.#types,
      new DerivedBody<S, U>(this.#owner, this.#instance.slots, body, this.#arguments, true),
      position,
    );
  }

  /**
   * Whether {@link derive} built this template, which a compile does for one
   * compile. An invocation of a derived template leaves the values of the
   * slots its body does not hold `undefined`. A level template and a
   * {@link levelPart} share the slots of their template and live as long as
   * it, so they are not derived.
   */
  get derived(): boolean {
    return this.#derived;
  }
  readonly #derived: boolean = false;

  /**
   * The prepared body, which a reader reads in `NodeContext.bind` of this
   * template and its slot values without an invocation node. Typed `unknown`
   * because a template body can hold a template's type.
   */
  get prepared(): unknown {
    return this.#body;
  }

  /** The names of the slots, in declaration order. */
  get slotNames(): readonly string[] {
    return Object.keys(this.#types);
  }

  /** The slot nodes of the prepared body, in declaration order. */
  get slotNodes(): readonly QuerySlotNode[] {
    return (this.#slotNodes ??= Object.values(this.#instance.slots));
  }
  #slotNodes: readonly QuerySlotNode[] | undefined;

  /**
   * An invocation of this template with `args`, slot values in declaration
   * order that an invocation of this template or of the template it was
   * derived from already checked. A measure or non-node result is returned
   * as {@link bind} returns it.
   */
  invoke(args: readonly SlotBinding[]): TemplateResult<T> {
    const body = this.#body;
    return (
      isQueryNode(body) ? this.#invoke(body, args, null) : this.boundRoot(args)
    ) as TemplateResult<T>;
  }

  /** Whether `slot` is one of the slots in this template's prepared body. */
  declares(slot: QuerySlotNode): boolean {
    return slot.owner === this.#owner;
  }
  prepare(): QueryTemplateInstance<S, T> {
    return new QueryTemplateInstance(this, createTemplateSlots(this.#types, {}));
  }
  /**
   * Supplies every slot and returns a node result inside a
   * {@link QueryInvocationNode}, except when the result is a measure node,
   * which is returned unchanged. Each call returns a new invocation node that
   * refers to the shared prepared body. List results are new lists on each
   * call.
   */
  bind<const B extends TemplateValues<S>>(
    values: B & Record<Exclude<keyof B, keyof S>, never>,
  ): TemplateResult<T> {
    return this.#instance.bind(values);
  }
  /**
   * {@link bind} with `build`, the builders of a table: with cached builders,
   * an invocation whose template body and slot values hold only nodes of the
   * table's chain is the one interned invocation of the template and values
   * (see `QueryInvocationNode`), and a list result holds the interned nodes
   * of its bound tree. A render context value keys by its fields, so the
   * result can hold an equal context of an earlier bind. `build.bind` calls it.
   */
  bindWith<const B extends TemplateValues<S>>(
    build: Pick<QueryBuilder, 'node'>,
    values: B & Record<Exclude<keyof B, keyof S>, never>,
  ): TemplateResult<T> {
    const args = this.#arguments(values, false) as readonly SlotBinding[];
    recordQueryTemplate('bind');
    const body = this.#body;
    if (!isQueryNode(body)) {
      return this.builtRoot(args, build) as TemplateResult<T>;
    }
    return this.#invoke(body, args, build.node) as TemplateResult<T>;
  }
  /**
   * {@link nest} during the preparation of another template's body: an
   * invocation of this template, whose prepared body a dialect composes
   * over a body fragment of its own. A prepared body that holds a level with
   * a context, or that is no node, is substituted into the parent body
   * instead: the parent's {@link levels} are found in its own prepared body,
   * and a dialect writes a level's context with the body of the template
   * that holds the level.
   */
  compose<const B extends TemplateArguments<S>>(
    values: B & Record<Exclude<keyof B, keyof S>, never>,
  ): TemplateInput<T> {
    return this.apply(values, 'compose') as TemplateInput<T>;
  }
  /**
   * {@link bind} during the preparation of another template's body, where a
   * value may be a slot of that template: the invocation wraps this
   * template's prepared body, and a reader resolves each such slot through
   * the enclosing invocation.
   */
  nest<const B extends TemplateArguments<S>>(
    values: B & Record<Exclude<keyof B, keyof S>, never>,
  ): TemplateInput<T> {
    return this.apply(values, 'nest') as TemplateInput<T>;
  }
  apply(values: Readonly<Record<string, unknown>>, mode: 'bind' | 'nest' | 'compose'): unknown {
    const args = this.#arguments(values, mode !== 'bind') as readonly SlotBinding[];
    recordQueryTemplate(mode === 'compose' ? 'compose' : 'bind');
    const body = this.#body;
    if (mode === 'compose' && !this.#nests(body)) {
      nodeAccounting?.recordSubstitution('compose');
      return substituteSlots(
        body,
        NodeContext.empty.bind(this as QueryTemplate<SlotTypes, TemplateValue>, args),
      );
    }
    if (!isQueryNode(body)) {
      return this.boundRoot(args);
    }
    return this.#invoke(body, args, null);
  }
  /** Whether {@link compose} of this template's prepared body `body` is an invocation of it. */
  #nests(body: unknown): boolean {
    return isQueryNode(body) && (body.kinds & NodeKinds.levelContext) === 0;
  }

  /**
   * The invocation of `body` with `args`, built with `make`, or a new
   * uncached invocation when `make` is `null`.
   */
  #invoke(body: QueryNode, args: readonly SlotBinding[], make: MakeNode | null): unknown {
    // Operand readers identify measures by class. A measure result is fixed
    // in the body or supplied as a slot value, preserving identity on rebind.
    if (QueryMeasureNode.is(body)) {
      return this.boundRoot(args);
    }
    if (QuerySlotNode.is(body) && this.declares(body)) {
      const value = args[body.body.index];
      if (!(value instanceof QueryNodeBase) || QueryMeasureNode.is(value)) {
        return value;
      }
    }
    const parts: InvocationParts = {
      template: this as QueryTemplate<SlotTypes, TemplateValue>,
      prepared: body,
      arguments: args,
    };
    return make === null ? new QueryInvocationNode(parts) : make(QueryInvocationNode, parts);
  }

  /**
   * The tree the prepared body binds to with `args`, built by
   * {@link substituteSlots} on each call: only the paths that hold a slot are
   * new nodes, and fixed branches keep their identity. Node accounting
   * records each call with its reader.
   */
  boundRoot(args: readonly SlotBinding[]): unknown {
    return this.boundBody(this.#body, args);
  }

  /**
   * {@link boundRoot}, with each new node built by `build`: with the cached
   * builders of a table, a node whose body holds only interned nodes is the
   * one interned node of that body.
   */
  builtRoot(args: readonly SlotBinding[], build: Pick<QueryBuilder, 'node'>): unknown {
    nodeAccounting?.recordSubstitution('builtRoot');
    return substituteSlotsWith(
      this.#body,
      NodeContext.empty.bind(this as QueryTemplate<SlotTypes, TemplateValue>, args),
      build.node,
    );
  }

  /**
   * {@link boundRoot} for `body`, a prepared body that holds this template's
   * slots, such as an invocation's rewritten prepared body.
   */
  boundBody(body: unknown, args: readonly SlotBinding[]): unknown {
    nodeAccounting?.recordSubstitution('substituteSlots');
    return substituteSlots(
      body,
      NodeContext.empty.bind(this as QueryTemplate<SlotTypes, TemplateValue>, args),
    );
  }

  /**
   * Whether an invocation with `args` is closed: the prepared body holds no
   * open node apart from its own slots, and no argument is open. A context
   * argument with any field is open, as a level that carries it is.
   */
  closedWith(args: readonly SlotBinding[]): boolean {
    if (!this.closedApartFromSlots) {
      return false;
    }
    for (let index = 0; index < args.length; index++) {
      if (!closedArgument(args[index])) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether `prepared`, this template's prepared body or a body read in its
   * place, holds a slot that the template does not declare. The template
   * keeps the answer for its own prepared body.
   */
  holdsUndeclaredSlot(prepared: QueryNode): boolean {
    if (prepared !== this.#body) {
      return holdsUndeclaredSlot(prepared, this as QueryTemplate<SlotTypes, TemplateValue>);
    }
    return (this.#undeclaredSlot ??= holdsUndeclaredSlot(
      prepared,
      this as QueryTemplate<SlotTypes, TemplateValue>,
    ));
  }
  /** {@link holdsUndeclaredSlot} of the template's own prepared body, computed on first use. */
  #undeclaredSlot: boolean | undefined;

  /**
   * The highest level of an interning table that stores a node or a syntax
   * of the prepared body ({@link heldLevel}); computed on first use. A
   * cached invocation of the template is stored in a table of at least this
   * level.
   */
  get heldLevel(): number {
    return (this.#heldLevel ??= heldLevel(this.#body));
  }
  #heldLevel: number | undefined;

  /** Whether the prepared body holds no open node apart from its own slots; computed on first use. */
  get closedApartFromSlots(): boolean {
    return (this.#fixedClosed ??= closedApartFrom(this.#body, this.#owner));
  }
  #fixedClosed: boolean | undefined;
}

/** Whether every node in `value` apart from the slots of `owner` is closed. */
function closedApartFrom(value: unknown, owner: object): boolean {
  if (value instanceof QueryNodeBase) {
    if (value.closed) {
      return true;
    }
    if (QuerySlotNode.is(value)) {
      return value.owner === owner;
    }
    if (value.kind === 'select' || value.kind === 'set_operation') {
      const { context } = value.body as { context?: unknown };
      if (context !== undefined && !(QuerySlotNode.is(context) && context.owner === owner)) {
        if (!isStructuralLevelContext(context as object)) {
          return false;
        }
      }
    } else if (QueryInvocationNode.is(value)) {
      // An argument may be a slot of `owner`, whose value the enclosing invocation checks.
      return (
        value.template.closedApartFromSlots &&
        value.arguments.every((arg) => closedArgumentApartFrom(arg, owner))
      );
    } else if (value.kind === 'param' || value.kind === 'placeholder' || value.kind === 'syntax') {
      return false;
    }
    return closedApartFrom(value.body, owner);
  }
  if (Array.isArray(value)) {
    return value.every((item) => closedApartFrom(item, owner));
  }
  if (value === null || typeof value !== 'object') {
    return true;
  }
  return Object.values(value).every((item) => closedApartFrom(item, owner));
}

/** Whether a slot value is closed: a closed node, an empty context, or a list of closed nodes. */
function closedArgument(value: SlotBinding): boolean {
  if (value === undefined) {
    return true;
  }
  if (value instanceof QueryNodeBase) {
    return value.closed;
  }
  if (Array.isArray(value)) {
    return value.every((item: SlotBinding) => closedArgument(item));
  }
  return Object.keys(value).length === 0;
}

/** {@link closedArgument}, counting the slots of `owner` and the nodes closed apart from them as closed. */
function closedArgumentApartFrom(value: SlotBinding, owner: object): boolean {
  if (value instanceof QueryNodeBase) {
    return closedApartFrom(value, owner);
  }
  if (Array.isArray(value)) {
    return value.every((item: SlotBinding) => closedArgumentApartFrom(item, owner));
  }
  return closedArgument(value);
}

/**
 * The body, slots, and slot owner a template shares with the template it is
 * built from, the argument check of the slot types it shares, or `null` when
 * it declares more slots, and whether it is `QueryTemplate.derived`.
 */
class DerivedBody<S extends SlotTypes, T extends TemplateValue> {
  readonly owner: object;
  readonly slots: TemplateSlots<S>;
  readonly body: TemplateInput<T>;
  readonly arguments: ReturnType<typeof prepareTemplateArguments> | null;
  readonly derived: boolean;
  constructor(
    owner: object,
    slots: TemplateSlots<S>,
    body: TemplateInput<T>,
    args: ReturnType<typeof prepareTemplateArguments> | null,
    derived: boolean,
  ) {
    this.owner = owner;
    this.slots = slots;
    this.body = body;
    this.arguments = args;
    this.derived = derived;
  }
}

/** An instance's bindings are independent; invoking it never changes a previous result. */
export class QueryTemplateInstance<S extends SlotTypes, T extends TemplateValue> {
  readonly slots: TemplateSlots<S>;
  readonly #definition: QueryTemplate<S, T>;
  constructor(definition: QueryTemplate<S, T>, slots: TemplateSlots<S>) {
    this.#definition = definition;
    this.slots = slots;
    recordQueryTemplate('instance');
  }
  bind<const B extends TemplateValues<S>>(
    values: B & Record<Exclude<keyof B, keyof S>, never>,
  ): TemplateResult<T> {
    return this.#definition.apply(values, 'bind') as TemplateResult<T>;
  }
}

/**
 * What `bind` returns for a template of `T`: a node result can be an
 * invocation of it, which positions such as `expression` or `statement`
 * already admit.
 */
export type TemplateResult<T> = [T] extends [QueryNode]
  ? [QueryInvocationNode<T & QueryNode>] extends [T]
    ? T
    : T | QueryInvocationNode<T & QueryNode>
  : T;

/** What a template body is: a node of a kind, or a list of nodes of the given kinds. */
export type TemplatePosition = TemplateNodeKind | { readonly list: TemplateNodeTypes };

export function queryTemplate<const S extends SlotTypes>(
  types: S,
  build: (
    slots: TemplateSlots<S>,
    tq: TemplateQueryFactories,
  ) => TemplateInput<QueryExpressionNode>,
): QueryTemplate<S>;
export function queryTemplate<const K extends TemplatePosition, const S extends SlotTypes>(
  position: K,
  types: S,
  build: (slots: TemplateSlots<S>, tq: TemplateQueryFactories) => TemplateInput<PositionValue<K>>,
): QueryTemplate<S, PositionValue<K>>;
export function queryTemplate(
  first: SlotTypes | TemplatePosition,
  second:
    | SlotTypes
    | ((
        slots: TemplateSlots<SlotTypes>,
        tq: TemplateQueryFactories,
      ) => TemplateInput<TemplateValue>),
  third?: (
    slots: TemplateSlots<SlotTypes>,
    tq: TemplateQueryFactories,
  ) => TemplateInput<TemplateValue>,
): QueryTemplate<SlotTypes, TemplateValue> {
  // A list position has the shape of slot declarations, so the builder's position decides.
  if (typeof first !== 'string' && typeof second === 'function') {
    return new QueryTemplate(first, second, 'expression');
  }
  if (typeof second !== 'object' || third === undefined) {
    throw new QueryTemplateError('A positioned template requires slot declarations and a builder.');
  }
  return new QueryTemplate(second, third, first as TemplatePosition);
}
