import type { InternedHolder, InternedMark } from './interned_mark.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';
import type { QueryParser } from './query_parser.ts';
import {
  isQueryNode,
  levelContextIn,
  type LevelParameters,
  type QueryIdentifierNode,
  type QueryLevelNode,
  type QueryNode,
} from './query_node.ts';
import {
  listExpressionBindings,
  lookupName,
  nameBindings,
  type ExpressionBindings,
  type LevelScoping,
  type NameBinding,
  type NameNamespace,
} from './level_frames.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import type { QueryTemplate } from './query_template.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { TransparentVisitError } from './transparent_visit_error.ts';
import type { SlotBinding, SlotTypes, TemplateValue } from './query_template_slot.ts';

/** The part of a level a walk reads in a level frame (see {@link NodeContext.enterLevel}). */
export type LevelPart = 'sources' | 'clauses';

/** The parser and scoping rules of a context chain, which its contexts share. */
export interface ContextRoot {
  /** The parser a visit parses text leaves with; `null` to visit them as text. */
  readonly parser: QueryParser | null;
  /** The rules a name lookup answers by; `null` in a chain without them. */
  readonly scoping: LevelScoping | null;
}

/** The root of the empty context: no parser and no scoping rules. */
const EMPTY_ROOT: ContextRoot = { parser: null, scoping: null };

/** A slot's value and the environment in which a walk reads that value. */
export interface SlotResolution {
  readonly value: SlotBinding;
  readonly environment: NodeContext;
}

/** A node a walk reads, and the environment in which it reads that node. */
export interface EnvironmentNode {
  readonly node: QueryNode;
  readonly environment: NodeContext;
}

/**
 * The context a walk reads a node in. It carries two chains:
 * - the template invocations that the walk of prepared bodies has entered,
 *   innermost first. A walk enters an invocation node to read its prepared
 *   body, and resolves a slot node against the innermost entered invocation
 *   whose template declares the slot. The slot's value is read outside that
 *   invocation, in the same level frames.
 * - the level frames the walk has entered, innermost first (see
 *   {@link enterLevel}), which answer the names a {@link lookup} reads. A
 *   slot's value keeps the level frames of the place it is read in, because
 *   the names in the value resolve where the value is placed.
 */
export class NodeContext implements InternedHolder {
  /**
   * Passes the template and the slot values of each invocation the context
   * entered, and the level of its frame and of each enclosing context, to
   * `mark`.
   */
  markInterned(mark: InternedMark): void {
    this.#markIn(mark, null);
  }

  /**
   * Marks a context reached from the invocation chain of level frame `frame`.
   * That chain holds the frame as its innermost frame, so this traversal skips
   * it to avoid marking the same frame again. Pass `null` when no caller marks
   * this context's frame.
   */
  #markIn(mark: InternedMark, frame: NodeContext | null): void {
    if (this === NodeContext.empty) {
      return;
    }
    this.#template?.markInterned(mark);
    mark.value(this.#arguments);
    mark.value(this.#level);
    if (this.#enclosing !== null) {
      this.#enclosing.#markIn(mark, null);
    }
    const own = this.#frame;
    if (this.#outer !== null) {
      this.#outer.#markIn(mark, own);
    }
    // The level frame of an invocation context, which its outer chain does not always reach.
    if (own !== null && own !== this && own !== frame) {
      own.#markIn(mark, null);
    }
  }

  /** The environment outside every invocation, without a parser. */
  static readonly empty = new NodeContext(null, [], null, EMPTY_ROOT, null);

  /**
   * The context outside every invocation in which a visit parses each text
   * leaf it reaches with `parser`, unless a dialect already read the leaf,
   * and in which a lookup answers names under the parser's scoping rules.
   */
  static parsing(parser: QueryParser): NodeContext {
    return new NodeContext(null, [], null, { parser, scoping: parser.scoping }, null);
  }

  /**
   * The context outside every invocation in which a lookup answers names
   * under `scoping` and a visit reads text leaves as text.
   */
  static scoped(scoping: LevelScoping): NodeContext {
    return new NodeContext(null, [], null, { parser: null, scoping }, null);
  }

  /** The template of the innermost entered invocation; `null` in the empty environment. */
  readonly #template: QueryTemplate<SlotTypes, TemplateValue> | null;
  /** The slot values of the innermost entered invocation, in declaration order. */
  readonly #arguments: readonly SlotBinding[];
  /** The environment outside the innermost entered invocation; `null` in the empty environment. */
  readonly #outer: NodeContext | null;
  /** The parser and the scoping rules of a walk in this context. */
  readonly #root: ContextRoot;
  /** The innermost level frame: this context when it is a frame; `null` outside every level. */
  readonly #frame: NodeContext | null;
  /** The level of a level frame; `null` in a context that is not a frame. */
  readonly #level: QueryLevelNode | null;
  /** The part of {@link #level} a walk in a level frame reads. */
  readonly #part: LevelPart;
  /** The level frame around a level frame; `null` in a context that is not a frame, or outside every level. */
  readonly #enclosing: NodeContext | null;
  /**
   * The bindings of a level frame that answer expression names, listed by
   * the first expression lookup in the frame; `null` before it and in a
   * context that is not a frame. The frame fixes its level, part and
   * invocations, so the list holds for the frame's lifetime.
   */
  #expressionBindings: ExpressionBindings | null = null;

  /**
   * A context of the given invocation chain and root. Without `level`, its
   * innermost level frame is `frame`; with `level`, it is a level frame of
   * `part` of `level` inside `frame`, and the invocations outside its own
   * are read in this frame (see {@link #inFrame}).
   */
  private constructor(
    template: QueryTemplate<SlotTypes, TemplateValue> | null,
    args: readonly SlotBinding[],
    outer: NodeContext | null,
    root: ContextRoot,
    frame: NodeContext | null,
    level: QueryLevelNode | null = null,
    part: LevelPart = 'clauses',
  ) {
    this.#template = template;
    this.#arguments = args;
    this.#root = root;
    this.#frame = level === null ? frame : this;
    this.#outer = level === null ? outer : NodeContext.#inFrame(outer, this);
    this.#level = level;
    this.#part = part;
    this.#enclosing = level === null ? null : frame;
  }

  /**
   * A copy of every context of the invocation chain `chain`, with the level
   * frames and root of the new level frame `frame`. A slot's value is read
   * outside its invocation in the reader's frames ({@link valueContext}), so
   * a frame that holds the chain this way lets every slot read in the frame
   * return a context that exists.
   */
  static #inFrame(chain: NodeContext | null, frame: NodeContext): NodeContext | null {
    if (chain === null) {
      return null;
    }
    return new NodeContext(
      chain.#template,
      chain.#arguments,
      NodeContext.#inFrame(chain.#outer, frame),
      frame.#root,
      frame,
    );
  }

  /**
   * The context in which `part` of `level`, a select or set operation read
   * in this context, is read: a level frame whose bindings {@link lookup}
   * answers, inside this context's level frames, with this context's
   * invocations. The frame holds the level node and reads its parts when a
   * lookup asks; it copies no part of the level. A walk enters `'sources'` for the
   * level's `WITH` entries and `FROM` relations, which do not see the
   * level's own sources, and `'clauses'` for every other part of the level.
   * Entering inside `n` invocations allocates `n + 1` contexts.
   */
  enterLevel(level: QueryLevelNode, part: LevelPart): NodeContext {
    return new NodeContext(
      this.#template,
      this.#arguments,
      this.#outer,
      this.#root,
      this.#frame,
      level,
      part,
    );
  }

  /** The innermost level frame this context reads in; `null` outside every level. */
  get frame(): NodeContext | null {
    return this.#frame;
  }

  /** The level frame around this context's innermost level frame; `null` when there is none. */
  get enclosingFrame(): NodeContext | null {
    const frame = this.#frame;
    return frame === null ? null : frame.#enclosing;
  }

  /** The level of the innermost level frame, or `null` outside every level. */
  get level(): QueryLevelNode | null {
    const frame = this.#frame;
    return frame === null ? null : frame.#level;
  }

  /** The bindings of this level frame that answer expression names (see `listExpressionBindings`). */
  get expressionBindings(): ExpressionBindings {
    return (this.#expressionBindings ??= listExpressionBindings(this));
  }

  /** The part of {@link level} a walk in this context reads; `'clauses'` outside every level. */
  get part(): LevelPart {
    const frame = this.#frame;
    return frame === null ? 'clauses' : frame.#part;
  }

  /**
   * This context's invocations with the level frames and the root of
   * `reader`: this context itself when they match, and otherwise one new
   * context. A slot's value, read in the context outside its invocation,
   * is read this way in the frames of the reader that reached the slot.
   */
  withFramesOf(reader: NodeContext): NodeContext {
    return this.#frame === reader.#frame && this.#root === reader.#root
      ? this
      : new NodeContext(this.#template, this.#arguments, this.#outer, reader.#root, reader.#frame);
  }

  /**
   * The context in which the values of the slots that `declaring`'s
   * invocation declares are read by a walk in this context: the invocation
   * chain outside `declaring`, with this context's level frames and root.
   * `declaring` is a result of {@link declaring} in this context.
   */
  valueContext(declaring: NodeContext): NodeContext {
    return declaring.#outer!.withFramesOf(this);
  }

  /**
   * What `node` reads as in this context, and the context to read that in;
   * `undefined` when nothing in the context answers it.
   * - A slot is answered by the innermost entered invocation that declares
   *   it: its value, read outside that invocation.
   * - An identifier is answered by the innermost level frame that binds it
   *   (`lookupName` in `level_frames.ts`), under the scoping rules of the
   *   context's parser: the node that binds it, the context to read that
   *   node in, and the frame. A qualified identifier looks its qualifier up
   *   among the `FROM` sources. An unqualified one is a table name in a
   *   `'sources'` frame and an expression name in a `'clauses'` frame;
   *   `namespace` names another position, such as a window name.
   * An unknown identifier, such as a source column, answers `undefined`.
   * The answer allocates one record; the search allocates nothing.
   */
  lookup(
    node: QuerySlotNode | QueryIdentifierNode,
    namespace?: NameNamespace,
  ): ContextLookup | undefined {
    if (QuerySlotNode.is(node)) {
      const declaring = this.declaring(node);
      return declaring === undefined
        ? undefined
        : {
            value: declaring.#arguments[node.body.index],
            context: this.valueContext(declaring),
            frame: null,
          };
    }
    const [name, inferred] = identifierLookup(node, this.part);
    const found = lookupName(this, name, namespace ?? inferred, this.scoping);
    return toLookup(found);
  }

  /**
   * Every binding that answers the identifier `node` in this context,
   * innermost first: the answer of {@link lookup} and the bindings it
   * shadows (`nameBindings`), for a caller that refuses an ambiguous or
   * shadowed name.
   */
  lookupAll(node: QueryIdentifierNode, namespace?: NameNamespace): ContextLookup[] {
    const [name, inferred] = identifierLookup(node, this.part);
    return nameBindings(this, name, namespace ?? inferred, this.scoping).map((found) =>
      toLookup(found),
    );
  }

  /**
   * The binding of the name `name` in `namespace`, for a caller that holds
   * a name rather than an identifier node, such as a table name a level
   * reads; see {@link lookup}.
   */
  lookupName(name: string, namespace: NameNamespace): ContextLookup | undefined {
    const found = lookupName(this, name, namespace, this.scoping);
    return toLookup(found);
  }

  /**
   * The name the placeholder named `name` reads as in this context, as
   * {@link lookup} answers a slot or an identifier: the name with the suffix
   * of the innermost level frame whose level declares parameters
   * ({@link parameterScope}) when that level lists `name`, and `name` itself
   * otherwise. It allocates nothing.
   */
  lookupParameter(name: string): string {
    const scope = this.parameterScope();
    return scope === undefined || scope.suffix === '' || !scope.names.includes(name)
      ? name
      : name + scope.suffix;
  }

  /**
   * The parameters the innermost level frame whose level's context declares
   * them binds (`QueryRenderContext.parameters`); `undefined` outside every
   * such level. A level whose context declares none, such as a subquery
   * level, reads the parameters of the levels around it.
   */
  parameterScope(): LevelParameters | undefined {
    for (let frame = this.#frame; frame !== null; frame = frame.#enclosing) {
      const context = levelContextIn(frame.#level!, frame);
      if (context !== undefined && !QuerySlotNode.is(context) && context.parameters !== undefined) {
        return context.parameters;
      }
    }
    return undefined;
  }

  /** The scoping rules a lookup in this context answers names by. */
  get scoping(): LevelScoping {
    const { scoping } = this.#root;
    if (scoping === null) {
      throw new QueryTemplateError(
        'A name lookup needs a context with scoping rules (NodeContext.parsing or NodeContext.scoped).',
      );
    }
    return scoping;
  }

  /** The parser a visit in this context parses text leaves with; `null` to visit them as text. */
  get parser(): QueryParser | null {
    return this.#root.parser;
  }

  /**
   * This context with `parser` as the parser of a visit: the context itself
   * when it has that parser, and otherwise a context of its invocations and
   * level frames that carries it (see {@link #withRoot}).
   */
  withParser(parser: QueryParser): NodeContext {
    const root = this.#root;
    return root.parser === parser
      ? this
      : this.#withRoot({ parser, scoping: root.scoping ?? parser.scoping });
  }

  /**
   * This context with `scoping` as the rules its lookups answer names by:
   * the context itself when it has those rules, and otherwise a context of
   * its invocations and level frames that carries them and its parser.
   */
  withScoping(scoping: LevelScoping): NodeContext {
    const root = this.#root;
    return root.scoping === scoping ? this : this.#withRoot({ parser: root.parser, scoping });
  }

  /**
   * This context's invocations with `root`, inside its level frames built
   * again with `root`, so that a binding a lookup answers is read with it.
   * A slot read carries the reader's root (see {@link valueContext}), so the
   * contexts outside the invocations keep theirs. It allocates one context,
   * and one for each level frame.
   */
  #withRoot(root: ContextRoot): NodeContext {
    const frame = this.#frame;
    if (frame === this) {
      return this.#frameWithRoot(root);
    }
    return new NodeContext(
      this.#template,
      this.#arguments,
      this.#outer,
      root,
      frame === null ? null : frame.#frameWithRoot(root),
    );
  }

  /** This level frame, and the frames around it, built again with `root`. */
  #frameWithRoot(root: ContextRoot): NodeContext {
    const enclosing = this.#enclosing;
    return new NodeContext(
      this.#template,
      this.#arguments,
      this.#outer,
      root,
      enclosing === null ? null : enclosing.#frameWithRoot(root),
      this.#level,
      this.#part,
    );
  }

  /** The environment in which the prepared body of `invocation` is read. */
  enter(invocation: QueryInvocationNode): NodeContext {
    return new NodeContext(
      invocation.template,
      invocation.arguments,
      this,
      this.#root,
      this.#frame,
    );
  }

  /**
   * The environment in which the prepared body of `template` is read with
   * `args`, its slot values in declaration order, without an invocation node.
   */
  bind(
    template: QueryTemplate<SlotTypes, TemplateValue>,
    args: readonly SlotBinding[],
  ): NodeContext {
    return new NodeContext(template, args, this, this.#root, this.#frame);
  }

  /** Whether the environment has entered no invocation. */
  get isEmpty(): boolean {
    return this.#outer === null;
  }

  /** The slot values of the innermost entered invocation, in declaration order; empty in the empty environment. */
  get arguments(): readonly SlotBinding[] {
    return this.#arguments;
  }

  /**
   * The value of `slot` from the innermost entered invocation whose template
   * declares it, or `undefined` when no entered invocation declares `slot`.
   */
  resolve(slot: QuerySlotNode): SlotResolution | undefined {
    const declaring = this.declaring(slot);
    return declaring === undefined
      ? undefined
      : { value: declaring.#arguments[slot.body.index], environment: this.valueContext(declaring) };
  }

  /**
   * The innermost entered environment whose invocation's template declares
   * `slot`, or `undefined` when none does: the slot's value is its
   * {@link arguments} at the slot's index, read in {@link valueContext}. It
   * is the one place a reader resolves a slot, and it allocates nothing.
   */
  declaring(slot: QuerySlotNode): NodeContext | undefined {
    const template = this.#template;
    const outer = this.#outer;
    if (template === null || outer === null) {
      return undefined;
    }
    return template.declares(slot) ? this : outer.declaring(slot);
  }

  /**
   * The node a walk reads in place of `node`: a slot's value, the prepared
   * body of an invocation that `enters` accepts, or the node another node
   * reads as without an environment (a parsed text leaf's parse, an authored
   * node's expression), repeated until the node reads as itself. An
   * invocation that `enters` rejects is returned as is, in the environment
   * that reads its arguments. A slot that no entered invocation declares is
   * returned as is. This is the one place a reader resolves a node that
   * reads as another (see `QueryNodeBase.transparent`).
   */
  read(
    node: QueryNode,
    enters: (invocation: QueryInvocationNode) => boolean = entersEvery,
  ): EnvironmentNode {
    if (!node.readsThrough) {
      return { node, environment: this };
    }
    if (QuerySlotNode.is(node)) {
      const resolved = this.resolve(node);
      if (resolved === undefined) {
        return { node, environment: this };
      }
      if (!isNodeValue(resolved.value)) {
        throw new QueryTemplateError('A slot in a node position is bound to a list or a context.');
      }
      return resolved.environment.read(resolved.value, enters);
    }
    if (QueryInvocationNode.is(node)) {
      return enters(node)
        ? this.enter(node).read(node.prepared, enters)
        : { node, environment: this };
    }
    const next = QueryNodeBase.readsAsOf(node);
    return next === node ? { node, environment: this } : this.read(next, enters);
  }

  /**
   * Calls `visit` with each node that a walk reads in place of `node`, and
   * the environment it reads that node in: a slot's value, each element of a
   * list slot's value (an array or a list node), an invocation's prepared
   * body, or a parsed text leaf's parse, until the node is none of these. A
   * slot bound to `undefined` reads as nothing, and a slot that no entered
   * invocation declares is visited as is.
   */
  each(node: QueryNode, visit: (node: QueryNode, environment: NodeContext) => void): void {
    if (!node.readsThrough) {
      visit(node, this);
      return;
    }
    if (QuerySlotNode.is(node)) {
      const resolved = this.resolve(node);
      if (resolved === undefined) {
        visit(node, this);
        return;
      }
      const { value, environment } = resolved;
      if (value === undefined) {
        return;
      }
      const elements = QueryListNode.elementsOf(value);
      if (elements !== undefined) {
        for (const element of elements) {
          environment.each(element, visit);
        }
        return;
      }
      if (!isQueryNode(value)) {
        throw new QueryTemplateError('A slot in a node position is bound to a context.');
      }
      environment.each(value, visit);
      return;
    }
    if (QueryInvocationNode.is(node)) {
      this.enter(node).each(node.prepared, visit);
      return;
    }
    const next = QueryNodeBase.readsAsOf(node);
    if (next === node) {
      visit(node, this);
    } else {
      this.each(next, visit);
    }
  }

  /**
   * Whether `test(read, environment, arg)` passes for a node that {@link each}
   * visits for `node`. Stops at the first node that passes.
   */
  some<A>(
    node: QueryNode,
    test: (node: QueryNode, environment: NodeContext, arg: A) => boolean,
    arg: A,
  ): boolean {
    if (!node.readsThrough) {
      return test(node, this, arg);
    }
    if (QuerySlotNode.is(node)) {
      const resolved = this.resolve(node);
      if (resolved === undefined) {
        return test(node, this, arg);
      }
      const { value, environment } = resolved;
      if (value === undefined) {
        return false;
      }
      const elements = QueryListNode.elementsOf(value);
      if (elements !== undefined) {
        for (const element of elements) {
          if (environment.some(element, test, arg)) {
            return true;
          }
        }
        return false;
      }
      if (!isQueryNode(value)) {
        throw new QueryTemplateError('A slot in a node position is bound to a context.');
      }
      return environment.some(value, test, arg);
    }
    if (QueryInvocationNode.is(node)) {
      return this.enter(node).some(node.prepared, test, arg);
    }
    const next = QueryNodeBase.readsAsOf(node);
    return next === node ? test(node, this, arg) : this.some(next, test, arg);
  }

  /**
   * The nodes a walk reads for the list `list`, an array, a list node, or a
   * list slot in a list's place, each with the environment it reads that
   * node in: list slots, as the whole list or as an element, contribute the
   * elements of their values; see {@link each}.
   */
  readList(list: readonly QueryNode[] | QueryNode): EnvironmentNode[] {
    const reads: EnvironmentNode[] = [];
    const visit = (node: QueryNode, environment: NodeContext): void => {
      reads.push({ node, environment });
    };
    const elements = QueryListNode.elementsOf(list);
    if (elements === undefined) {
      this.each(list as QueryNode, visit);
    } else {
      for (const element of elements) {
        this.each(element, visit);
      }
    }
    return reads;
  }

  /**
   * Calls `visitor`'s handler for the node `node` reads as in this context,
   * with that node, `arg`, and the context it is read in: a slot as its value
   * (`visitor.unbound` for a slot no entered invocation declares; without
   * it, the visit throws `TransparentVisitError`), an invocation as its
   * prepared body, and an
   * authored node or a text leaf as the node it reads as, parsing the leaf
   * with this context's parser when no dialect has read it. A handler that
   * returns the node it received returns `node`, so a rewriting visitor keeps
   * a slot, an invocation, or a text leaf in place. A node that reads as
   * itself costs one bit test. Entering an invocation allocates one context.
   * Reading a slot allocates one context when the context outside its
   * invocation has other level frames or another root than the reader (see
   * {@link valueContext}).
   */
  visit<R, A>(node: QueryNode, visitor: QueryNodeVisitor<R, A>, arg: A): R {
    return NodeContext.#visitIn(node, visitor, arg, this);
  }

  static #visitIn<R, A>(
    node: QueryNode,
    visitor: QueryNodeVisitor<R, A>,
    arg: A,
    start: NodeContext,
  ): R {
    let read: QueryNode = node;
    let context = start;
    while (read.readsThrough) {
      if (QuerySlotNode.is(read)) {
        const declaring = context.declaring(read);
        if (declaring === undefined) {
          if (visitor.unbound === undefined) {
            throw new TransparentVisitError();
          }
          return visitor.unbound(read, arg, context);
        }
        const value = declaring.#arguments[read.body.index];
        if (!isNodeValue(value)) {
          throw new QueryTemplateError(
            'A slot in a node position is bound to a list or a context.',
          );
        }
        read = value;
        context = context.valueContext(declaring);
        continue;
      }
      if (QueryInvocationNode.is(read)) {
        context = context.enter(read);
        read = read.prepared;
        continue;
      }
      const next = QueryNodeBase.readsAsOf(read, context.#root.parser);
      if (next === read) {
        break;
      }
      read = next;
    }
    const result: unknown = QueryNodeBase.acceptIn(read, visitor, arg, context);
    // A visitor that returns the node it read returns the node it was given.
    return (result === read ? node : result) as R;
  }

  /**
   * Whether `test(child, context, arg)` passes for a child of `node`, a node
   * read in this context, with each child read as {@link some} reads it: a
   * list slot contributes its value's elements, and a slot bound to
   * `undefined` contributes nothing. Stops at the first child that passes.
   */
  someChild<A>(
    node: QueryNode,
    test: (child: QueryNode, context: NodeContext, arg: A) => boolean,
    arg: A,
  ): boolean {
    return node.someChild(someChildRead, { context: this, test, arg });
  }

  /**
   * The nodes in place of the list `list`, an array, a list node, or a list
   * slot in a list's place, each of which reads in this environment as the
   * walk of {@link readList} reads it: a slot that an entered invocation
   * declares contributes its value, or each element of a list value, and
   * contributes nothing when bound to `undefined`. A node of the list itself
   * is returned as it is, and a node of a slot value goes inside invocations
   * of the templates between the value's environment and this one (see
   * {@link wrap}), so nodes of one list keep apart the arguments of two
   * invocations of one template.
   */
  splice(list: readonly QueryNode[] | QueryNode): QueryNode[] {
    const nodes: QueryNode[] = [];
    this.#splice(list, this, nodes);
    return nodes;
  }

  #splice(list: readonly QueryNode[] | QueryNode, at: NodeContext, into: QueryNode[]): void {
    const elements = QueryListNode.elementsOf(list);
    if (elements === undefined) {
      this.#spliceNode(list as QueryNode, at, into);
      return;
    }
    for (const element of elements) {
      this.#spliceNode(element, at, into);
    }
  }

  /** {@link splice} of one node read in `at`. */
  #spliceNode(node: QueryNode, at: NodeContext, into: QueryNode[]): void {
    const resolved = QuerySlotNode.is(node) ? at.resolve(node) : undefined;
    if (resolved === undefined) {
      into.push(at === this ? node : at.wrap(node));
      return;
    }
    const { value, environment } = resolved;
    if (value === undefined) {
      return;
    }
    if (QueryListNode.elementsOf(value) === undefined && !isQueryNode(value)) {
      throw new QueryTemplateError('A slot in a node position is bound to a context.');
    }
    this.#splice(value as readonly QueryNode[] | QueryNode, environment, into);
  }

  /**
   * Whether the optional field `value` reads as absent in this environment:
   * it is absent, or a slot whose value, read through the slots it is bound
   * to, is `undefined`.
   */
  isAbsent(value: QueryNode | undefined): boolean {
    if (value === undefined) {
      return true;
    }
    const resolved = QuerySlotNode.is(value) ? this.resolve(value) : undefined;
    if (resolved === undefined) {
      return false;
    }
    const bound = resolved.value;
    return bound === undefined || (isQueryNode(bound) && resolved.environment.isAbsent(bound));
  }

  /**
   * The node a walk reads for the optional field `value`, or `undefined` when
   * the field is absent or is a slot bound to `undefined`; see {@link read}.
   */
  readOptional(value: QueryNode | undefined): EnvironmentNode | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (QuerySlotNode.is(value)) {
      const resolved = this.resolve(value);
      if (resolved !== undefined) {
        if (resolved.value === undefined) {
          return undefined;
        }
        if (!isNodeValue(resolved.value)) {
          throw new QueryTemplateError(
            'A slot in a node position is bound to a list or a context.',
          );
        }
        return resolved.environment.readOptional(resolved.value);
      }
    }
    return this.read(value);
  }

  /**
   * `node`, read in this environment, as a node that reads the same outside
   * it: a node that holds a slot goes inside an invocation of the innermost
   * entered template, and that invocation is wrapped the same way outside it
   * while it still holds a slot. A walk that moves a node out of the prepared
   * body it read the node in keeps the node's slot values this way.
   */
  wrap(node: QueryNode): QueryNode {
    if (!node.holdsSlot) {
      return node;
    }
    const template = this.#template;
    const outer = this.#outer;
    if (template === null || outer === null) {
      return node;
    }
    return outer.wrap(
      new QueryInvocationNode({ template, prepared: node, arguments: this.#arguments }),
    );
  }
}

/** What {@link NodeContext.lookup} answers: the value or binding a node reads as, and where to read it. */
export interface ContextLookup {
  /** A slot's value, or the node that binds an identifier. */
  readonly value: SlotBinding;
  /** The context to read {@link value} in. */
  readonly context: NodeContext;
  /** The level frame that binds an identifier; `null` for a slot. */
  readonly frame: NodeContext | null;
}

/** The {@link ContextLookup} of a name binding. */
function toLookup(found: NameBinding): ContextLookup;
function toLookup(found: NameBinding | undefined): ContextLookup | undefined;
function toLookup(found: NameBinding | undefined): ContextLookup | undefined {
  return found === undefined
    ? undefined
    : { value: found.binding, context: found.context, frame: found.frame };
}

/** The name `node` is looked up by, and the namespace its form and `part` give it. */
function identifierLookup(node: QueryIdentifierNode, part: LevelPart): [string, NameNamespace] {
  const path = node.body;
  if (Array.isArray(path) && path.length > 1) {
    return [path.slice(0, -1).join('.'), 'qualifier'];
  }
  const name = Array.isArray(path) ? path[0]! : path;
  return [name, part === 'sources' ? 'relation' : 'expression'];
}

/** What {@link NodeContext.someChild} passes from a node to the reads of its children. */
interface ChildTest<A> {
  readonly context: NodeContext;
  readonly test: (child: QueryNode, context: NodeContext, arg: A) => boolean;
  readonly arg: A;
}

function someChildRead<A>(child: QueryNode, walk: ChildTest<A>): boolean {
  return walk.context.some(child, walk.test, walk.arg);
}

/** Whether a slot value fills a node position: a query node other than a list node. */
function isNodeValue(value: SlotBinding): value is QueryNode {
  return isQueryNode(value) && !QueryListNode.is(value);
}

/** The default `enters` of {@link NodeContext.read}, kept so a read allocates no test. */
function entersEvery(): boolean {
  return true;
}
