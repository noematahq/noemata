import type { ASTNode } from '@marcbachmann/cel-js';
import { CELTypeError } from './cel_errors.ts';
import type { CommonSubexpressionPlan } from './extract_common.ts';
import { STDLIB, type StdlibFn } from './stdlib.ts';

/**
 * A compiled, row-evaluable closure. Takes a shared mutable `ctx`
 * (column-cells written in by the caller per row, plus any
 * context-variable values) and returns the cell value for this node.
 *
 * Closures are produced once per expression by {@link compileNode};
 * the hot path is a single function dispatch per node instead of the
 * AST walk + `switch` per node per row.
 */
export type CompiledNode = (ctx: Record<string, unknown>) => unknown;

/**
 * Marks a common-subexpression slot as not-yet-computed for the current
 * row. Distinct from every value a closure can produce (closures return
 * primitives, objects, arrays, or null — never this symbol), so the
 * accessor can tell "unset" from a legitimately cached `null`.
 */
const CSE_UNSET = Symbol('cel.cse.unset');

/**
 * Threaded through compilation when common-subexpression elimination is
 * active: the analysis ({@link CommonSubexpressionPlan}) plus the
 * memoized accessor closures, one per slot, built lazily on first
 * encounter and shared across every occurrence.
 */
interface CSESession {
  readonly plan: CommonSubexpressionPlan;
  readonly accessors: Array<CompiledNode | undefined>;
}

/**
 * Compile a parsed CEL AST node into a closure tree. Resolves stdlib
 * bindings, picks the right `==` / arithmetic strategy, and inlines
 * lazy short-circuit semantics for `coalesce` / `if_else` so users
 * get CEL ternary-style laziness through the curated helpers too.
 *
 * Policy A null handling lives here — see the row evaluator's
 * docstring for the full set of rules; this module is just the
 * compile-time equivalent.
 */
export function compileNode(node: ASTNode): CompiledNode {
  return compile(node, undefined);
}

/**
 * Compile `root` with common-subexpression elimination, per `plan`.
 * Duplicated non-trivial subexpressions are compiled once into shared
 * accessor closures that compute lazily and cache per row under their
 * slot id; the returned closure resets those slots before each row.
 * Equivalent to {@link compileNode} when the plan lifts nothing.
 */
export function compileNodeWithCSE(root: ASTNode, plan: CommonSubexpressionPlan): CompiledNode {
  if (!plan.hasSlots) {
    return compile(root, undefined);
  }
  const session: CSESession = { plan, accessors: new Array(plan.slotIds.length) };
  const closure = compile(root, session);
  const slotIds = plan.slotIds;
  return (ctx) => {
    for (let i = 0; i < slotIds.length; i += 1) {
      ctx[slotIds[i]] = CSE_UNSET;
    }
    return closure(ctx);
  };
}

/**
 * Compile one node, transparently substituting the shared memoized
 * accessor when `node` is a common-subexpression slot root. Children
 * recurse back through here, so nested slots compose.
 */
function compile(node: ASTNode, session: CSESession | undefined): CompiledNode {
  if (session) {
    const slot = session.plan.slotOf(node);
    if (slot !== undefined) {
      return accessorFor(session, slot, node);
    }
  }
  return compileDispatch(node, session);
}

/**
 * The memoized accessor for `slot`. Built once per slot — its body is
 * dispatched directly (bypassing `node`'s own slot check to avoid
 * self-recursion; children stay slot-aware) — then cached on first read
 * per row under the slot id and replayed for every later occurrence.
 */
function accessorFor(session: CSESession, slot: number, node: ASTNode): CompiledNode {
  const existing = session.accessors[slot];
  if (existing) {
    return existing;
  }
  const inner = compileDispatch(node, session);
  const id = session.plan.slotIds[slot];
  const accessor: CompiledNode = (ctx) => {
    const cached = ctx[id];
    if (cached !== CSE_UNSET) {
      return cached;
    }
    const value = inner(ctx);
    ctx[id] = value;
    return value;
  };
  session.accessors[slot] = accessor;
  return accessor;
}

function compileDispatch(node: ASTNode, session: CSESession | undefined): CompiledNode {
  const c = (child: ASTNode): CompiledNode => compile(child, session);
  switch (node.op) {
    case 'value': {
      const v = node.args;
      return () => v;
    }
    case 'id': {
      const name = node.args;
      return (ctx) => ctx[name] ?? null;
    }
    case '+':
    case '-':
    case '*':
    case '/':
    case '%': {
      const op = node.op;
      const a = c(node.args[0]);
      const b = c(node.args[1]);
      return (ctx) => {
        const av = a(ctx);
        if (av == null) return null;
        const bv = b(ctx);
        if (bv == null) return null;
        return arith(op, av, bv);
      };
    }
    case '==':
    case '!=': {
      const negate = node.op === '!=';
      const a = c(node.args[0]);
      const b = c(node.args[1]);
      return (ctx) => {
        const av = a(ctx);
        if (av == null) return null;
        const bv = b(ctx);
        if (bv == null) return null;
        const eq = equals(av, bv);
        return negate ? !eq : eq;
      };
    }
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const op = node.op;
      const a = c(node.args[0]);
      const b = c(node.args[1]);
      return (ctx) => {
        const av = a(ctx);
        if (av == null) return null;
        const bv = b(ctx);
        if (bv == null) return null;
        return compare(op, av, bv);
      };
    }
    case '&&': {
      const a = c(node.args[0]);
      const b = c(node.args[1]);
      return (ctx) => {
        const av = a(ctx);
        if (av === false) return false;
        const bv = b(ctx);
        if (bv === false) return false;
        if (av == null || bv == null) return null;
        return Boolean(av) && Boolean(bv);
      };
    }
    case '||': {
      const a = c(node.args[0]);
      const b = c(node.args[1]);
      return (ctx) => {
        const av = a(ctx);
        if (av === true) return true;
        const bv = b(ctx);
        if (bv === true) return true;
        if (av == null || bv == null) return null;
        return Boolean(av) || Boolean(bv);
      };
    }
    case '!_': {
      const a = c(node.args);
      return (ctx) => {
        const v = a(ctx);
        if (v == null) return null;
        return !v;
      };
    }
    case '-_': {
      const a = c(node.args);
      return (ctx) => {
        const v = a(ctx);
        if (v == null) return null;
        if (typeof v === 'number') return -v;
        if (typeof v === 'bigint') return -v;
        throw new CELTypeError('-_', [describeType(v)]);
      };
    }
    case '?:': {
      const cond = c(node.args[0]);
      const thenC = c(node.args[1]);
      const elseC = c(node.args[2]);
      return (ctx) => (cond(ctx) ? thenC(ctx) : elseC(ctx));
    }
    case '.':
    case '.?': {
      const base = c(node.args[0]);
      const field = node.args[1];
      return (ctx) => {
        const b = base(ctx);
        if (b == null || typeof b !== 'object') return null;
        const v = (b as Record<string, unknown>)[field];
        return v === undefined ? null : v;
      };
    }
    case '[]':
    case '[?]': {
      const base = c(node.args[0]);
      const key = c(node.args[1]);
      return (ctx) => {
        const b = base(ctx);
        const k = key(ctx);
        if (b == null || k == null || typeof b !== 'object') return null;
        const v = (b as Record<string | number, unknown>)[k as string | number];
        return v === undefined ? null : v;
      };
    }
    case 'in': {
      const item = c(node.args[0]);
      const collection = c(node.args[1]);
      return (ctx) => {
        const col = collection(ctx);
        if (col == null) return null;
        const i = item(ctx);
        if (Array.isArray(col)) {
          // Coercion-aware membership so a CEL int (bigint) matches a JSON
          // number element, mirroring `==` (`Array.includes` would not).
          return i == null
            ? null
            : col.some((element) => {
                const [iv, ev] = coerceForEquality(i, element);
                return iv === ev;
              });
        }
        if (typeof col === 'object') {
          return i == null ? null : Object.prototype.hasOwnProperty.call(col, i as PropertyKey);
        }
        return null;
      };
    }
    case 'list': {
      const items = (node.args as readonly ASTNode[]).map(c);
      return (ctx) => items.map((fn) => fn(ctx));
    }
    case 'map': {
      const pairs = (node.args as readonly [ASTNode, ASTNode][]).map(
        ([k, v]) => [c(k), c(v)] as const,
      );
      return (ctx) => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of pairs) {
          const key = k(ctx);
          if (key == null) continue;
          out[String(key)] = v(ctx);
        }
        return out;
      };
    }
    case 'call': {
      const [name, args] = node.args;
      // `has(obj.field)` walks the path structurally to tolerate
      // nulls anywhere along the chain.
      if (name === 'has' && args.length === 1) {
        const probe = compileHas(args[0]);
        return (ctx) => probe(ctx);
      }
      // `is_null(x)` — SQL `IS NULL`. Uses the same path-tolerant
      // walker; negates the result for non-presence.
      if (name === 'is_null' && args.length === 1) {
        const probe = compileHas(args[0]);
        return (ctx) => !probe(ctx);
      }
      // `coalesce(a, b)` — lazy: only evaluate `b` when `a` is null.
      // Matches CEL ternary semantics through the curated helper.
      if (name === 'coalesce' && args.length === 2) {
        const a = c(args[0]);
        const b = c(args[1]);
        return (ctx) => {
          const av = a(ctx);
          if (av !== null && av !== undefined) return av;
          return b(ctx) ?? null;
        };
      }
      // `if_else(cond, then, else)` — lazy: branches are evaluated
      // only when chosen. Null condition takes the else branch
      // (Policy A "filter context treats null as false").
      if (name === 'if_else' && args.length === 3) {
        const cond = c(args[0]);
        const thenC = c(args[1]);
        const elseC = c(args[2]);
        return (ctx) => (cond(ctx) ? thenC(ctx) : elseC(ctx));
      }
      // Validation already rejected unknown stdlib names; the lookup
      // here is a safety net.
      const fn = STDLIB[name];
      if (!fn) {
        throw new CELTypeError(`call:${name}`, []);
      }
      const argFns = args.map(c);
      return (ctx) =>
        invokeStdlib(
          name,
          fn,
          argFns.map((f) => f(ctx)),
        );
    }
    case 'rcall': {
      const [name, receiver, args] = node.args;
      const fn = STDLIB[name];
      if (!fn) {
        throw new CELTypeError(`rcall:${name}`, []);
      }
      const recvFn = c(receiver);
      const argFns = args.map(c);
      return (ctx) => invokeStdlib(name, fn, [recvFn(ctx), ...argFns.map((f) => f(ctx))]);
    }
  }
}

/**
 * Compile a `has(...)` argument into a presence-probe closure that
 * tolerates nulls along the access chain. Returns `false` (not null)
 * for missing or null links — matches CEL's macro semantics.
 */
function compileHas(node: ASTNode): (ctx: Record<string, unknown>) => boolean {
  switch (node.op) {
    case 'id': {
      const name = node.args;
      return (ctx) => {
        const v = ctx[name];
        return v !== null && v !== undefined;
      };
    }
    case '.':
    case '.?': {
      const base = compileHasBase(node.args[0]);
      const field = node.args[1];
      return (ctx) => {
        const b = base(ctx);
        if (b == null || typeof b !== 'object') return false;
        const v = (b as Record<string, unknown>)[field];
        return v !== null && v !== undefined;
      };
    }
    case '[]':
    case '[?]': {
      const base = compileHasBase(node.args[0]);
      const key = compileNode(node.args[1]);
      return (ctx) => {
        const b = base(ctx);
        const k = key(ctx);
        if (b == null || k == null || typeof b !== 'object') return false;
        const v = (b as Record<string | number, unknown>)[k as string | number];
        return v !== null && v !== undefined;
      };
    }
    default: {
      const fn = compileNode(node);
      return (ctx) => {
        const v = fn(ctx);
        return v !== null && v !== undefined;
      };
    }
  }
}

function compileHasBase(node: ASTNode): CompiledNode {
  if (node.op === 'id') {
    const name = node.args;
    return (ctx) => ctx[name] ?? null;
  }
  if (node.op === '.' || node.op === '.?') {
    const base = compileHasBase(node.args[0]);
    const field = node.args[1];
    return (ctx) => {
      const b = base(ctx);
      if (b == null || typeof b !== 'object') return null;
      return (b as Record<string, unknown>)[field] ?? null;
    };
  }
  if (node.op === '[]' || node.op === '[?]') {
    const base = compileHasBase(node.args[0]);
    const key = compileNode(node.args[1]);
    return (ctx) => {
      const b = base(ctx);
      const k = key(ctx);
      if (b == null || k == null || typeof b !== 'object') return null;
      return (b as Record<string | number, unknown>)[k as string | number] ?? null;
    };
  }
  return compileNode(node);
}

function arith(op: '+' | '-' | '*' | '/' | '%', a: unknown, b: unknown): unknown {
  // String concatenation (only `+`).
  if (op === '+' && typeof a === 'string' && typeof b === 'string') {
    return a + b;
  }
  const aBig = typeof a === 'bigint';
  const bBig = typeof b === 'bigint';
  const aNum = typeof a === 'number';
  const bNum = typeof b === 'number';
  // Reject mixed numeric/non-numeric early — JS coercion would
  // silently produce junk (e.g. `1 + "hello"` → "1hello").
  if (!(aBig || aNum) || !(bBig || bNum)) {
    throw new CELTypeError(op, [describeType(a), describeType(b)]);
  }
  if (aBig && bBig) {
    switch (op) {
      case '+':
        return (a as bigint) + (b as bigint);
      case '-':
        return (a as bigint) - (b as bigint);
      case '*':
        return (a as bigint) * (b as bigint);
      case '/':
        return (a as bigint) / (b as bigint);
      case '%':
        return (a as bigint) % (b as bigint);
    }
  }
  const an = aBig ? Number(a as bigint) : (a as number);
  const bn = bBig ? Number(b as bigint) : (b as number);
  switch (op) {
    case '+':
      return an + bn;
    case '-':
      return an - bn;
    case '*':
      return an * bn;
    case '/':
      return an / bn;
    case '%':
      return an % bn;
  }
}

/**
 * Coerce a value pair for equality comparison: `Date` → epoch ms, and a
 * `bigint`/`number` mix to two numbers (so a CEL integer cell and a JS
 * number from JSON compare equal). Returns the coerced pair without
 * judging compatibility — the caller decides whether a kind mismatch is
 * an error (`==`) or simply a non-match (`in`).
 */
function coerceForEquality(a: unknown, b: unknown): [unknown, unknown] {
  let av: unknown = a instanceof Date ? a.valueOf() : a;
  let bv: unknown = b instanceof Date ? b.valueOf() : b;
  if (typeof av === 'bigint' && typeof bv === 'number') av = Number(av);
  else if (typeof bv === 'bigint' && typeof av === 'number') bv = Number(bv);
  return [av, bv];
}

function equals(a: unknown, b: unknown): boolean {
  const [av, bv] = coerceForEquality(a, b);
  // Reject mixed kinds (string vs number etc.) — equality between
  // incompatible types is almost always a user error.
  if (typeof av !== typeof bv) {
    throw new CELTypeError('==', [describeType(a), describeType(b)]);
  }
  return av === bv;
}

/**
 * Invoke a stdlib function, translating any `TypeError` raised by the
 * implementation into a {@link CELTypeError} so callers only ever see
 * the categorized CEL error.
 */
function invokeStdlib(name: string, fn: StdlibFn, args: unknown[]): unknown {
  try {
    return fn(...args);
  } catch (err) {
    if (err instanceof TypeError) {
      throw new CELTypeError(`call:${name}`, args.map(describeType));
    }
    throw err;
  }
}

function describeType(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (v instanceof Date) return 'date';
  if (Array.isArray(v)) return 'list';
  return typeof v;
}

function compare(op: '<' | '<=' | '>' | '>=', a: unknown, b: unknown): boolean {
  let av: number | string | bigint =
    a instanceof Date ? a.valueOf() : (a as number | string | bigint);
  let bv: number | string | bigint =
    b instanceof Date ? b.valueOf() : (b as number | string | bigint);
  if (typeof av === 'bigint' && typeof bv !== 'bigint') {
    av = Number(av);
  } else if (typeof bv === 'bigint' && typeof av !== 'bigint') {
    bv = Number(bv);
  }
  // After bigint→number coercion, the kinds must match. Comparing
  // string and number with `<` is almost always a user error.
  if (typeof av !== typeof bv) {
    throw new CELTypeError(op, [describeType(a), describeType(b)]);
  }
  switch (op) {
    case '<':
      return av < bv;
    case '<=':
      return av <= bv;
    case '>':
      return av > bv;
    case '>=':
      return av >= bv;
  }
}
