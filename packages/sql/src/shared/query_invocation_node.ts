import type { AnalysisContext } from './analysis_context.ts';
import type { FreePlaceholder, FreePlaceholderDialect } from './free_placeholders.ts';
import type { QueryLiteralNode, QueryNode } from './query_node.ts';
import { StatementFacts } from './statement_facts.ts';
import { QueryNodeBase, type QueryChildMap, type QueryChildTest } from './query_node_base.ts';
import { markSlotBinding, type InternedMark } from './interned_mark.ts';
import { InvocationWalkError } from './invocation_walk_error.ts';
import { ALL_NODE_KINDS, NodeKinds } from './node_kinds.ts';
import type { ParseContext } from './parse_context.ts';
import type { QueryNodeText } from './query_node_text.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { structuralKeyIn, structuralTextIn } from './structural_key_in.ts';
import { NodeContext } from './node_context.ts';
import type { QueryTemplate } from './query_template.ts';
import type { SlotBinding, SlotTypes, TemplateValue } from './query_template_slot.ts';

/** What an invocation is built from: the template, the prepared body, and the slot values in declaration order. */
export interface InvocationParts {
  readonly template: QueryTemplate<SlotTypes, TemplateValue>;
  readonly prepared: QueryNode;
  readonly arguments: readonly SlotBinding[];
}

/**
 * A template invocation: the template, the prepared body that every
 * invocation of the template shares (the node's `body`), and the slot values
 * in declaration order. Readers resolve the slots through the arguments
 * (`NodeRead`, `NodeContext`), so no bound tree is built. The
 * structural key is the bound tree's, hashed from the prepared body and the
 * slot values. The exact key holds the template's {@link QueryTemplate.id},
 * the prepared body when it is not the template's own, and the slot values.
 *
 * The cached builders intern an invocation (`build.bind`) when the template
 * is not derived, the template's body and the arguments hold only nodes of
 * the storage table's chain, and every argument has a key. Other invocations
 * are uncached.
 */
export class QueryInvocationNode<R extends QueryNode = QueryNode> extends QueryNodeBase<
  'invocation',
  R
> {
  readonly #template: QueryTemplate<SlotTypes, TemplateValue>;
  readonly #arguments: readonly SlotBinding[];
  /** See {@link cachedTables}; `undefined` before the first read. */
  #facts: StatementFacts | undefined;

  /**
   * The invocation is closed when the prepared body apart from its slots and
   * every argument are closed. Its kinds are those of the prepared body
   * without the slots `template` declares, and those of the arguments.
   */
  constructor({ template, prepared, arguments: args }: InvocationParts) {
    const closed = template.closedWith(args);
    // The body is the prepared body, a node of the position the invocation holds with slots in it.
    super('invocation', prepared as R, invocationKinds(template, prepared, args, closed), closed);
    this.#template = template;
    this.#arguments = args;
  }

  /** An invocation reads as its prepared body (see `NodeContext.read`). */
  protected static override readonly transparent = true;

  /**
   * Passes the template, the prepared body and the slot values that are
   * nodes or lists of nodes to `mark`. A level context holds no node.
   */
  override markInterned(mark: InternedMark): void {
    this.#template.markInterned(mark);
    mark.node(this.body);
    for (const argument of this.#arguments) {
      markSlotBinding(argument, mark);
    }
  }

  /** `NodeContext.visit` reads an invocation as its prepared body, so no handler takes it. */
  protected accept<T>(): T {
    throw new TypeError(
      'An invocation node reads as its prepared body and has no visitor handler.',
    );
  }

  /**
   * An invocation's children are its prepared body's, read through its
   * arguments; a walk reads them with `NodeRead` or `NodeContext`.
   * Throws, because a list of child nodes has no environment to read them in.
   */
  override children(): readonly QueryNode[] {
    throw new InvocationWalkError('children');
  }

  /** Throws; see {@link children}. */
  someChild<A>(_test: QueryChildTest<A>, _arg: A): boolean {
    throw new InvocationWalkError('someChild');
  }

  /** Throws; a rewrite maps an invocation with `rewriteRead`. */
  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    throw new InvocationWalkError('mapChildren');
  }

  /**
   * Parses the prepared body and the value of each slot the body's parse
   * reaches in place, in one walk of the prepared body. A slot holds no
   * text, so no bound root is built. A slot in a position the parse leaves
   * as text, such as a row count, leaves its argument unparsed. Text leaves
   * keep their parses, so text reduces once per leaf.
   */
  protected override parseIn(context: ParseContext): void {
    // A prepared body without a slot reaches no argument, so it parses in the outer context.
    const prepared = this.body;
    QueryNodeBase.parseInPlace(
      prepared,
      prepared.holdsSlot ? new InvocationParse(this, context) : context,
    );
  }

  /** Parses a slot value in place: a node, or each node of a list. */
  static parseArgument(value: SlotBinding, context: ParseContext): void {
    if (value instanceof QueryNodeBase) {
      QueryNodeBase.parseInPlace(value as QueryNode, context);
      return;
    }
    if (Array.isArray(value)) {
      for (const element of value as readonly QueryNode[]) {
        QueryNodeBase.parseInPlace(element, context);
      }
    }
  }

  /** The template that `bind` was called on. */
  get template(): QueryTemplate<SlotTypes, TemplateValue> {
    return this.#template;
  }

  /** The prepared body, with a slot node in place of each value. */
  get prepared(): QueryNode {
    return this.body;
  }

  /** The slot values in slot declaration order. */
  get arguments(): readonly SlotBinding[] {
    return this.#arguments;
  }

  /**
   * The tables that the invocation reads in `context` (`referencedTables`),
   * cached on the invocation for a statement that a run reads before it
   * plans ({@link StatementFacts}).
   */
  cachedTables(context: AnalysisContext): ReadonlySet<string> {
    return (this.#facts ??= new StatementFacts()).tables(this as QueryNode, context);
  }

  /** {@link QueryNodeBase.freePlaceholders}, cached on the invocation ({@link StatementFacts}). */
  cachedFreePlaceholders(dialect: FreePlaceholderDialect): readonly FreePlaceholder[] {
    return (this.#facts ??= new StatementFacts()).freePlaceholders(this as QueryNode, dialect);
  }

  /** Writes the key text of {@link writeInvocationKey}. */
  override writeKey(text: QueryNodeText): void {
    writeInvocationKey(text, this.#template, this.body, this.#arguments);
  }

  /** Writes the key text of the invocation that `parts` build, before the node exists. */
  static override writePayload(text: QueryNodeText, parts: InvocationParts): void {
    writeInvocationKey(text, parts.template, parts.prepared, parts.arguments);
  }

  /**
   * Whether a table of `level` may not hold the invocation that `parts`
   * build: the template is derived, whose invocations a compile builds and
   * whose kept body the table of the compile holds; the template's body
   * holds a node or a syntax of a table below `level`; a prepared body other
   * than the template's holds an uncached node; or an argument holds an
   * uncached node or a node of a table below `level`.
   */
  static override holdsUncachedNode(parts: InvocationParts, level: number): boolean {
    const { template, prepared } = parts;
    return (
      template.derived ||
      template.heldLevel > level ||
      (prepared !== template.prepared && QueryNodeBase.holdsUncachedNode(prepared, level)) ||
      QueryNodeBase.holdsUncachedNode(parts.arguments, level)
    );
  }

  /** An invocation keeps no AST fragment; its template keeps the fragment of its prepared body. */
  override get keepsAST(): boolean {
    return false;
  }

  /** The exact key holds the prepared body and the arguments, so it builds no root. */
  protected override isOwnStructure(): boolean {
    return false;
  }

  /**
   * The structural key of the bound tree, hashed from the prepared body with
   * each slot read through this invocation's arguments (see
   * {@link structuralKeyIn}). Reading it builds no bound root.
   */
  override get structuralKey(): string {
    return (
      QueryNodeBase.keptStructuralKey(this) ??
      QueryNodeBase.keepStructuralKey(
        this,
        structuralKeyIn(this.body, NodeContext.empty.enter(this)),
      )
    );
  }

  /** The structural text of the bound tree, written from the prepared body and the arguments without building it. */
  override structuralText(): string {
    return structuralTextIn(this.body, NodeContext.empty.enter(this));
  }

  /**
   * This invocation with each slot of a literal kind that holds a literal
   * bound to itself, so a compile reads the slot as an opaque leaf, and the
   * literals by slot index; `null` when no such slot holds a literal.
   */
  openLiterals(): OpenLiterals | null {
    const slots = this.#template.slotNodes;
    const args = this.#arguments;
    let open: SlotBinding[] | undefined;
    let values: SlotBinding[] | undefined;
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      const slot = slots[index]!;
      if (LITERAL_SLOT_KINDS.has(slot.body.types as string) && isLiteral(value)) {
        (open ??= args.slice())[index] = slot;
        (values ??= new Array<SlotBinding>(args.length))[index] = value;
      }
    }
    return open === undefined
      ? null
      : {
          open: new QueryInvocationNode({
            template: this.#template,
            prepared: this.body,
            arguments: open,
          }),
          values: values!,
        };
  }

  static is(value: unknown): value is QueryInvocationNode {
    return value instanceof QueryInvocationNode;
  }
}

/** See {@link QueryInvocationNode.openLiterals}. */
export interface OpenLiterals {
  /** The invocation with each literal slot that holds a literal bound to itself. */
  readonly open: QueryInvocationNode;
  /** The literals by slot index; `undefined` at a slot left as it was. */
  readonly values: readonly SlotBinding[];
}

/**
 * Writes the key text of an invocation of `template` over `prepared` with
 * `args`: the template's id, the prepared body when it is not the
 * template's own, and the slot values in declaration order. The id stands
 * for the template's body and slot owner, so two templates with equal bodies
 * key apart. A slot value without a key, such as a function or an instance
 * of a class outside the key encoding, records a refusal.
 */
function writeInvocationKey(
  text: QueryNodeText,
  template: QueryTemplate<SlotTypes, TemplateValue>,
  prepared: QueryNode,
  args: readonly SlotBinding[],
): void {
  text.ascii('{"template":');
  text.ascii(String(template.id));
  if (prepared !== template.prepared) {
    text.ascii(',"prepared":');
    text.child(prepared);
  }
  text.ascii(',"arguments":');
  text.payload(args, true);
  text.ascii('}');
}

/** The slot kinds that hold a literal. */
const LITERAL_SLOT_KINDS: ReadonlySet<string> = new Set(['number', 'string', 'bool', 'null']);

/**
 * The kinds of an invocation of `template` over `prepared` with `args`. It
 * holds a slot when an argument holds a slot of an enclosing template, or
 * when the prepared body holds a slot that the template does not declare, as
 * a rewritten or moved prepared body can. A closed invocation holds no slot.
 */
function invocationKinds(
  template: QueryTemplate<SlotTypes, TemplateValue>,
  prepared: QueryNode,
  args: readonly SlotBinding[],
  closed: boolean,
): number {
  const body = prepared.kinds;
  let kinds =
    ((body & ~NodeKinds.slot) | QueryNodeBase.kindsIn(args) | NodeKinds.invocation) &
    ALL_NODE_KINDS;
  if (closed) {
    return kinds & ~NodeKinds.slot;
  }
  if (
    (kinds & NodeKinds.slot) === 0 &&
    (body & NodeKinds.slot) !== 0 &&
    template.holdsUndeclaredSlot(prepared)
  ) {
    kinds |= NodeKinds.slot;
  }
  return kinds;
}

/** Whether a node in `value` is a slot that `template` does not declare, or holds one. */
export function holdsUndeclaredSlot(
  value: unknown,
  template: QueryTemplate<SlotTypes, TemplateValue>,
): boolean {
  if (value instanceof QueryNodeBase) {
    if (!value.holdsSlot) {
      return false;
    }
    if (QuerySlotNode.is(value)) {
      return !template.declares(value);
    }
    if (QueryInvocationNode.is(value)) {
      // A slot that the nested template does not declare may be one of `template`'s; it counts as undeclared.
      return (
        holdsUndeclaredSlot(value.arguments, template) ||
        holdsUndeclaredSlot(value.prepared, value.template)
      );
    }
    return holdsUndeclaredSlot(value.body, template);
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (holdsUndeclaredSlot(value[index], template)) {
        return true;
      }
    }
    return false;
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  for (const key in value) {
    if (
      Object.hasOwn(value, key) &&
      holdsUndeclaredSlot((value as Record<string, unknown>)[key], template)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A value of the kind and class of the bound root of `node`: the innermost
 * prepared body, or the slot value that a prepared body made of one of its
 * template's slots binds to. Reading it builds no bound root.
 */
export function invocationRootShape(node: QueryNode): unknown {
  let current: unknown = node;
  while (current instanceof QueryInvocationNode) {
    const { prepared } = current;
    current =
      QuerySlotNode.is(prepared) && current.template.declares(prepared)
        ? current.arguments[prepared.body.index]
        : prepared;
  }
  return current;
}

/** The kind of the bound root of `node` (see {@link invocationRootShape}). */
export function invocationRootKind(node: QueryNode): string | undefined {
  const shape = invocationRootShape(node);
  return shape instanceof QueryNodeBase ? shape.kind : undefined;
}

function isLiteral(value: unknown): value is QueryLiteralNode {
  return value instanceof QueryNodeBase && value.kind === 'literal';
}

/**
 * The parse context of an invocation's prepared body: the invocation and the
 * parse outside it. A parse of one invocation creates it, and it is dropped
 * when that parse returns.
 */
export class InvocationParse implements ParseContext {
  readonly parser: ParseContext['parser'];
  readonly #invocation: QueryInvocationNode;
  /** The parse outside the invocation, which reads its arguments. */
  readonly #outer: ParseContext;

  constructor(invocation: QueryInvocationNode, outer: ParseContext) {
    this.parser = outer.parser;
    this.#invocation = invocation;
    this.#outer = outer;
  }

  /** The invocation whose prepared body the parse reads: this one. */
  get invocation(): InvocationParse {
    return this;
  }

  /**
   * Parses the argument of `slot` in place, in the parse outside the
   * invocation, when the invocation's template declares the slot, and
   * otherwise in the next invocation out that declares it.
   */
  reach(slot: QuerySlotNode): void {
    if (!this.#invocation.template.declares(slot)) {
      this.#outer.invocation?.reach(slot);
      return;
    }
    QueryInvocationNode.parseArgument(this.#invocation.arguments[slot.body.index], this.#outer);
  }
}
