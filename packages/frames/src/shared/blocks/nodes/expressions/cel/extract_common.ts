import type { ASTNode } from '@marcbachmann/cel-js';

const SYNTHETIC_PREFIX = '__cse_';

/**
 * Plan for eliminating common subexpressions in a CEL expression.
 *
 * A subexpression that appears more than once and isn't trivial (a bare
 * identifier or literal) is assigned a *slot*: the row evaluator computes
 * it once per row, on first access, and reuses the cached result for
 * every other occurrence. So `json(foo).bar + json(foo).baz` parses
 * `foo` once instead of twice.
 *
 * The plan is pure structural analysis — it names the slots and maps AST
 * nodes to them. The memoization mechanism (lazy compute, per-row reset)
 * lives in `compile_node.ts`, which mints the closures these slots back.
 *
 * Laziness is preserved: a slot is computed only when first read, so a
 * shared subexpression sitting entirely inside an untaken branch (e.g.
 * `cond ? 0 : (x / y + x / y)` with `y == 0`) is never evaluated — it
 * cannot turn a previously lazy expression into an eager error.
 */
export interface CommonSubexpressionPlan {
  /**
   * Synthetic context ids, one per slot (e.g. `__cse_0`). The row
   * evaluator resets each to the unset sentinel before every row and
   * the accessor closures cache under them. Minted to avoid the user's
   * identifiers so a real column / context variable can't collide.
   */
  readonly slotIds: readonly string[];
  /** True when at least one subexpression was lifted to a slot. */
  readonly hasSlots: boolean;
  /**
   * The slot index for `node` if it is a memoized subexpression, else
   * `undefined`. All structurally-identical occurrences map to the same
   * slot. Only nodes seen during planning are known.
   */
  slotOf(node: ASTNode): number | undefined;
}

/**
 * Analyse a CEL AST and plan common-subexpression elimination.
 *
 * Walks the tree once to assign every node a structural key (identical
 * subexpressions share a key), counts occurrences, and lifts each
 * non-trivial key seen 2+ times to a slot. Trivial nodes — bare
 * identifiers and literals — are never lifted: re-reading a column cell
 * or a constant is cheaper than a memo check.
 *
 * `reserved` is the set of identifiers the user referenced; synthetic
 * slot ids are minted to avoid it (mirroring `extractAggregates`), so a
 * column or context variable can't shadow — or be shadowed by — a slot
 * in the shared row context.
 */
export function planCommonSubexpressions(
  ast: ASTNode,
  reserved: ReadonlySet<string>,
): CommonSubexpressionPlan {
  const keyByNode = new Map<ASTNode, string>();
  const counts = new Map<string, number>();
  const trivialKeys = new Set<string>();

  const keyOf = (node: ASTNode): string => {
    const cached = keyByNode.get(node);
    if (cached !== undefined) {
      return cached;
    }
    const key = computeKey(node, keyOf);
    keyByNode.set(node, key);
    return key;
  };

  forEachNode(ast, (node) => {
    const key = keyOf(node);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (node.op === 'id' || node.op === 'value') {
      trivialKeys.add(key);
    }
  });

  const slotByKey = new Map<string, number>();
  const slotIds: string[] = [];
  forEachNode(ast, (node) => {
    const key = keyByNode.get(node)!;
    if (slotByKey.has(key) || trivialKeys.has(key) || (counts.get(key) ?? 0) < 2) {
      return;
    }
    slotByKey.set(key, slotIds.length);
    slotIds.push(mintSlotId(slotIds.length, reserved));
  });

  return {
    slotIds,
    hasSlots: slotIds.length > 0,
    slotOf(node) {
      const key = keyByNode.get(node);
      return key === undefined ? undefined : slotByKey.get(key);
    },
  };
}

/**
 * A canonical string for `node`'s subtree. Two nodes share a key iff
 * they are the same expression — same operator, same operands, same
 * literal values. Children's keys are spliced in (memoized via `keyOf`),
 * so the cost is linear in tree size. Literals are encoded by type so
 * `1` (int), `1.0` (double), `"1"` (string) and `true` stay distinct.
 *
 * Every string a key embeds — literal values and identifier names alike
 * — is `JSON.stringify`-quoted, so a delimiter inside one can't forge a
 * collision with the surrounding structure. Identifier names need this
 * as much as literals do: `id("…")` spells them with arbitrary
 * characters, including the `,` that joins sibling keys.
 */
function computeKey(node: ASTNode, keyOf: (node: ASTNode) => string): string {
  switch (node.op) {
    case 'value': {
      const value = node.args;
      if (typeof value === 'bigint') {
        return `lit:bigint:${value}`;
      }
      return `lit:${typeof value}:${JSON.stringify(value) ?? 'undefined'}`;
    }
    case 'id':
      return `id:${JSON.stringify(node.args)}`;
    case 'call': {
      const [name, args] = node.args;
      return `call:${name}(${args.map(keyOf).join(',')})`;
    }
    case 'rcall': {
      const [name, receiver, args] = node.args;
      return `rcall:${name}:${keyOf(receiver)}(${args.map(keyOf).join(',')})`;
    }
    case '.':
    case '.?':
      return `${node.op}(${keyOf(node.args[0])},${node.args[1]})`;
    case 'list':
      return `list(${(node.args as readonly ASTNode[]).map(keyOf).join(',')})`;
    case 'map':
      return `map(${(node.args as readonly [ASTNode, ASTNode][])
        .map(([key, value]) => `${keyOf(key)}=>${keyOf(value)}`)
        .join(',')})`;
    case '!_':
    case '-_':
      return `${node.op}(${keyOf(node.args as ASTNode)})`;
    case '?:': {
      const [cond, thenNode, elseNode] = node.args;
      return `?:(${keyOf(cond)},${keyOf(thenNode)},${keyOf(elseNode)})`;
    }
    default: {
      // Binary arithmetic / comparison / logical, `[]`, `[?]`, `in`.
      const [left, right] = node.args as [ASTNode, ASTNode];
      return `${node.op}(${keyOf(left)},${keyOf(right)})`;
    }
  }
}

/**
 * Mint a slot id distinct from every user identifier. Base ids
 * (`__cse_0`, …) are unique per slot; the salt loop only engages if the
 * user referenced that exact name.
 */
function mintSlotId(slot: number, reserved: ReadonlySet<string>): string {
  let id = `${SYNTHETIC_PREFIX}${slot}`;
  for (let salt = 0; reserved.has(id); salt += 1) {
    id = `${SYNTHETIC_PREFIX}${slot}_${salt}`;
  }
  return id;
}

/** Visit `node` and every descendant AST node, pre-order. */
function forEachNode(node: ASTNode, visit: (node: ASTNode) => void): void {
  visit(node);
  walkChildren(node.args, (child) => forEachNode(child, visit));
}

function walkChildren(value: unknown, visit: (node: ASTNode) => void): void {
  if (!value || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      walkChildren(item, visit);
    }
    return;
  }
  if ('op' in (value as Record<string, unknown>)) {
    visit(value as ASTNode);
  }
}
