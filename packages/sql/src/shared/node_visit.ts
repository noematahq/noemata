import { nodeAccounting } from './node_accounting.ts';
import { ALL_NODE_KINDS, ENTERED_NODE_KINDS } from './node_kinds.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import {
  isQueryNode,
  levelContextIn,
  type QueryNode,
  type QueryRenderContext,
  type QueryLevelNode,
} from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryParser } from './query_parser.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { QueryTemplateError } from './query_template_error.ts';
import type { SlotBinding } from './query_template_slot.ts';
import { NodeContext } from './node_context.ts';

/** A handler of one node kind, called with the node and the traversal's context. */
export type VisitHandlers<S> = {
  readonly [K in QueryNode['kind']]?: (
    node: Extract<QueryNode, { kind: K }>,
    context: VisitContext<S>,
  ) => void;
};

/**
 * Returns the node that replaces `node`; `node` itself to keep it without
 * rewriting the nodes below it; or `undefined` to keep it and rewrite its
 * children.
 */
export type RewriteHandlers<S> = {
  readonly [K in QueryNode['kind']]?: (
    node: Extract<QueryNode, { kind: K }>,
    context: VisitContext<S>,
  ) => QueryNode | undefined;
};

/** A handler of {@link VisitHandlers} as the traversal calls it, for a node of the handler's kind. */
type VisitHandler<S> = (node: QueryNode, context: VisitContext<S>) => void;

/** A handler of {@link RewriteHandlers} as the rewrite calls it. */
type RewriteHandler<S> = (node: QueryNode, context: VisitContext<S>) => QueryNode | undefined;

/** The nodes where a traversal enters a scope: a query level or a CTE. */
export type ScopeNode = QueryLevelNode | Extract<QueryNode, { kind: 'values' | 'cte' }>;

/** What a traversal does at each node it visits. */
export interface VisitPass<S> {
  /** The pass's name in node accounting. */
  readonly name: string;
  /**
   * The {@link NodeKinds} groups of the nodes the handlers look for. The
   * traversal skips a subtree whose kinds have none of them; see {@link visit}.
   * A pass of `ALL_NODE_KINDS` visits every node, also those in no group,
   * such as literals.
   */
  readonly kinds: number;
  /** Handlers called before the node's children. */
  readonly enter: VisitHandlers<S>;
  /** Handlers called after the node's children, also when a handler skipped them. */
  readonly exit?: VisitHandlers<S>;
  /**
   * Called when the traversal enters and leaves a select, set operation,
   * `VALUES`, or CTE whose children it visits, after the node's enter handler
   * and before its exit handler, so a pass can push and pop the names the
   * scope binds.
   */
  readonly scope?: {
    readonly enter: (node: ScopeNode, context: VisitContext<S>) => void;
    readonly leave: (node: ScopeNode, context: VisitContext<S>) => void;
  };
}

/** What a rewrite does at each node it visits; see {@link rewrite}. */
export interface RewritePass<S> {
  /** The pass's name in node accounting. */
  readonly name: string;
  /** The {@link NodeKinds} groups of the nodes the handlers rewrite; see {@link VisitPass.kinds}. */
  readonly kinds: number;
  readonly enter: RewriteHandlers<S>;
}

/** Where a traversal starts. */
export interface VisitOptions {
  /** The environment the root is read in; the empty environment by default. */
  readonly environment?: NodeContext;
  /**
   * The parser that reads a text leaf that has no parse yet, in place, before
   * the traversal looks inside it. Without one, the traversal visits such a
   * leaf as a `syntax` node.
   */
  readonly parser?: QueryParser;
}

/**
 * The state of one traversal: the pass, its state, the template invocations
 * entered around the visited node, and whether a handler skipped or stopped.
 * One context serves the whole traversal; entering an invocation or a slot
 * value changes it, and leaving restores it, so visiting a node allocates
 * nothing.
 */
export class VisitContext<S> {
  /** The pass's own state. */
  readonly state: S;
  /** The parser that reads unparsed text leaves, or `null` to visit them as text. */
  readonly parser: QueryParser | null;
  /** The nodes visited, for node accounting. */
  visited = 0;

  readonly #visit: VisitPass<S> | null;
  readonly #rewrite: RewritePass<S> | null;
  /** The pass's kinds with {@link ENTERED_NODE_KINDS}; `-1` for a pass of every group, which enters every node. */
  readonly #entered: number;
  /** The environment the visited node is read in; entering an invocation or a slot value replaces it, and leaving restores it. */
  #environment: NodeContext;
  #skipped = false;
  #stopped = false;

  private constructor(
    pass: { visit: VisitPass<S> } | { rewrite: RewritePass<S> },
    state: S,
    options: VisitOptions,
  ) {
    this.state = state;
    this.parser = options.parser ?? null;
    this.#visit = 'visit' in pass ? pass.visit : null;
    this.#rewrite = 'rewrite' in pass ? pass.rewrite : null;
    const kinds = 'visit' in pass ? pass.visit.kinds : pass.rewrite.kinds;
    // A node in no group, such as a literal, has no kinds, so only a pass of every group visits it.
    this.#entered = kinds === ALL_NODE_KINDS ? -1 : kinds | ENTERED_NODE_KINDS;
    this.#environment = options.environment ?? NodeContext.empty;
  }

  /** Visits `node` with `pass`; see {@link visit}. */
  static visit<S>(node: QueryNode, pass: VisitPass<S>, state: S, options: VisitOptions): S {
    const context = new VisitContext({ visit: pass }, state, options);
    context.#visitNode(node);
    nodeAccounting?.recordTraversal(pass.name, context.visited);
    return state;
  }

  /** Rewrites `node` with `pass`; see {@link rewrite}. */
  static rewrite<S>(
    node: QueryNode,
    pass: RewritePass<S>,
    state: S,
    options: VisitOptions,
  ): QueryNode {
    const context = new VisitContext({ rewrite: pass }, state, options);
    const rewritten = context.#rewriteNode(node);
    nodeAccounting?.recordTraversal(pass.name, context.visited);
    nodeAccounting?.recordRewrite(pass.name, rewritten === node);
    // A root in a node position rewrites to a node; only a list slot's value is a list.
    return rewritten as QueryNode;
  }

  /** Leaves the children of the node whose enter handler is running unvisited. */
  skip(): void {
    this.#skipped = true;
  }

  /** Ends the traversal: no further node is visited and no further handler is called. */
  stop(): void {
    this.#stopped = true;
  }

  /** Whether a handler stopped the traversal. */
  get stopped(): boolean {
    return this.#stopped;
  }

  /** Whether the visited node is read inside an entered invocation. */
  get inInvocation(): boolean {
    return !this.#environment.isEmpty;
  }

  /**
   * The value of `slot` from the innermost entered invocation whose template
   * declares it, or `undefined` when none does or the value is `undefined`;
   * {@link declares} tells the two apart.
   */
  slotValue(slot: QuerySlotNode): SlotBinding {
    return this.#environment.declaring(slot)?.arguments[slot.body.index];
  }

  /** Whether an entered invocation declares `slot`. */
  declares(slot: QuerySlotNode): boolean {
    return this.#environment.declaring(slot) !== undefined;
  }

  /**
   * The level context of `level`, read in the visited node's environment: a
   * context slot reads as its value, and a context slot that no entered
   * invocation declares as itself.
   */
  levelContext(level: QueryLevelNode): QueryRenderContext | QuerySlotNode | undefined {
    return levelContextIn(level, this.#environment);
  }

  /** The environment the visited node is read in, for code that reads it with `NodeRead` or `NodeContext`. */
  environment(): NodeContext {
    return this.#environment;
  }

  /** Visits `node` and the nodes below it with this traversal's pass, in the visited node's environment. */
  visit(node: QueryNode): void {
    this.#visitNode(node);
  }

  /**
   * `node` rewritten with this traversal's pass in the visited node's
   * environment, for a handler that rewrites an operand itself, such as the
   * lowering of a macro.
   */
  rewrite(node: QueryNode): QueryNode {
    // A node outside a list slot's place rewrites to a node.
    return this.#rewriteNode(node) as QueryNode;
  }

  /** The node a traversal reads for a node that reads through without an environment (see `QueryNodeBase.readsAsOf`). */
  #readsAs(node: QueryNode): QueryNode {
    return QueryNodeBase.readsAsOf(node, this.parser);
  }

  /**
   * Visits `node` as read in the current frame: a slot as its value, an
   * invocation as its prepared body, a parsed text leaf as its parse, and
   * any other node by its handlers and children, unless its kinds have none
   * of the pass's groups.
   */
  #visitNode(node: QueryNode): void {
    if (this.#stopped) {
      return;
    }
    if (QuerySlotNode.is(node)) {
      const environment = this.#environment;
      const declaring = environment.declaring(node);
      if (declaring !== undefined) {
        this.#environment = environment.valueContext(declaring);
        this.#visitValue(declaring.arguments[node.body.index]);
        this.#environment = environment;
        return;
      }
    } else if ((node.kinds & this.#entered) === 0 && this.#entered !== -1) {
      return;
    } else if (QueryInvocationNode.is(node)) {
      const environment = this.#environment;
      this.#environment = environment.enter(node);
      this.#visitNode(node.prepared);
      this.#environment = environment;
      return;
    } else if (node.readsThrough) {
      const next = this.#readsAs(node);
      if (next !== node) {
        this.#visitNode(next);
        return;
      }
    }
    this.visited++;
    const pass = this.#visit!;
    // The dispatch of the traversal: the handler of the node's kind.
    const enter = dispatch<VisitHandler<S>>(pass.enter, node);
    if (enter !== undefined) {
      enter(node, this);
      if (this.#stopped) {
        return;
      }
    }
    if (this.#skipped) {
      this.#skipped = false;
    } else {
      const scope = pass.scope !== undefined && isScopeNode(node) ? pass.scope : undefined;
      scope?.enter(node as ScopeNode, this);
      node.someChild(VisitContext.#visitChild, this);
      if (this.#stopped) {
        return;
      }
      scope?.leave(node as ScopeNode, this);
    }
    const exit = pass.exit === undefined ? undefined : dispatch<VisitHandler<S>>(pass.exit, node);
    exit?.(node, this);
  }

  static #visitChild<T>(child: QueryNode, context: VisitContext<T>): boolean {
    context.#visitNode(child);
    return context.#stopped;
  }

  /** Visits a slot value: a node, or each element of a list; `undefined` holds no node. */
  #visitValue(value: SlotBinding): void {
    if (value === undefined) {
      return;
    }
    const elements = QueryListNode.elementsOf(value);
    if (elements !== undefined) {
      for (let index = 0; index < elements.length && !this.#stopped; index++) {
        this.#visitNode(elements[index]!);
      }
      return;
    }
    if (!isQueryNode(value)) {
      throw new QueryTemplateError('A slot in a node position is bound to a context.');
    }
    this.#visitNode(value);
  }

  /**
   * `node`, read in the current frame, rewritten as `rewriteRead` rewrites
   * it, without building a bound tree: a slot's value is rewritten in the
   * frame it is read in, and the slot stays when the value is unchanged; an
   * invocation's prepared body is rewritten in the frame it enters; a parsed
   * text leaf's parse is rewritten, and the leaf stays when the parse is
   * unchanged. Any other node whose kinds have one of the pass's groups is
   * passed to its handler, and otherwise kept.
   */
  #rewriteNode(node: QueryNode): QueryNode | readonly QueryNode[] {
    if (QuerySlotNode.is(node)) {
      const environment = this.#environment;
      const declaring = environment.declaring(node);
      if (declaring !== undefined) {
        this.#environment = environment.valueContext(declaring);
        const next = this.#rewriteValue(node, declaring.arguments[node.body.index]);
        this.#environment = environment;
        return next;
      }
    } else if ((node.kinds & this.#entered) === 0 && this.#entered !== -1) {
      return node;
    } else if (QueryInvocationNode.is(node)) {
      const { prepared } = node;
      const environment = this.#environment;
      this.#environment = environment.enter(node);
      const next = this.#rewriteNode(prepared) as QueryNode;
      this.#environment = environment;
      if (next === prepared) {
        return node;
      }
      return next.holdsSlot
        ? new QueryInvocationNode({
            template: node.template,
            prepared: next,
            arguments: node.arguments,
          })
        : next;
    } else if (node.readsThrough) {
      const read = this.#readsAs(node);
      if (read !== node) {
        const next = this.#rewriteNode(read);
        return next === read ? node : next;
      }
    }
    this.visited++;
    // The dispatch of the rewrite: the handler of the node's kind.
    const enter = dispatch<RewriteHandler<S>>(this.#rewrite!.enter, node);
    const replaced = enter?.(node, this);
    if (replaced !== undefined) {
      return replaced;
    }
    return node.mapChildren(VisitContext.#rewriteChild, this);
  }

  static #rewriteChild<T>(
    child: QueryNodeBase<string, unknown>,
    context: VisitContext<T>,
  ): QueryNodeBase<string, unknown> {
    // A list for a list slot is spliced into the list around it by `mapNodes`.
    return context.#rewriteNode(child as QueryNode) as QueryNodeBase<string, unknown>;
  }

  /** The rewrite of `slot`'s value: the slot itself when the value is unchanged. */
  #rewriteValue(slot: QuerySlotNode, value: SlotBinding): QueryNode | readonly QueryNode[] {
    const list = QueryListNode.elementsOf(value);
    if (list !== undefined) {
      let elements: QueryNode[] | undefined;
      for (let index = 0; index < list.length; index++) {
        const element = list[index]!;
        const next = this.#rewriteNode(element);
        if (elements === undefined) {
          if (next === element) {
            continue;
          }
          elements = list.slice(0, index);
        }
        if (Array.isArray(next)) {
          for (const item of next as readonly QueryNode[]) {
            elements.push(item);
          }
        } else {
          elements.push(next as QueryNode);
        }
      }
      return elements ?? slot;
    }
    if (!isQueryNode(value)) {
      return slot;
    }
    const next = this.#rewriteNode(value);
    return next === value ? slot : next;
  }
}

/** The handler of `node`'s kind in `handlers`; the one place a traversal dispatches on the kind. */
function dispatch<H>(handlers: object, node: QueryNode): H | undefined {
  // A handler map holds the handler of each kind under the kind's name.
  return (handlers as Readonly<Record<string, H | undefined>>)[node.kind];
}

function isScopeNode(node: QueryNode): node is ScopeNode {
  const { kind } = node;
  return kind === 'select' || kind === 'set_operation' || kind === 'values' || kind === 'cte';
}

/**
 * Visits `node` and the nodes below it with `pass`, from the root down, and
 * returns `state`. The traversal reads through template invocations without
 * building a bound tree: an invocation is visited as its prepared body, a
 * slot its template declares as its value (each element of a list value), and
 * a parsed text leaf as its parse. A slot that no entered invocation declares
 * and an unparsed text leaf are visited as nodes. Only nodes whose kinds have
 * one of `pass.kinds` are visited, so a handler is called only in subtrees
 * that hold a node of those groups; subtrees with text or slots are always
 * entered (see {@link ENTERED_NODE_KINDS}). Visiting a node allocates nothing.
 */
export function visit<S>(
  node: QueryNode,
  pass: VisitPass<S>,
  state: S,
  options: VisitOptions = {},
): S {
  return VisitContext.visit(node, pass, state, options);
}

/**
 * `node` rewritten with `pass`, from the root down, reading through
 * invocations as {@link visit} does. A handler returns the replacement of its
 * node, the node itself to keep it as is, or `undefined` to rewrite its
 * children. A node is replaced only when a node below it changes, so the
 * result is `node` itself when nothing changes, and a subtree whose kinds
 * have none of `pass.kinds` is returned without being visited.
 */
export function rewrite<S>(
  node: QueryNode,
  pass: RewritePass<S>,
  state: S,
  options: VisitOptions = {},
): QueryNode {
  return VisitContext.rewrite(node, pass, state, options);
}
