import { Observable } from 'rxjs';
import type { BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { ValueBinding } from '../context/value_binding.ts';
import { Combination } from '../expressions/combination.ts';
import type { UpdateBatch } from '../expressions/update_batch.ts';
import type { Hooks } from './hooks.ts';
import { getCurrentHooks } from './hooks_context.ts';
import { depsEqual } from './deps_equal.ts';
import { ScopePool } from './scope_pool.ts';
import { type CompileFn, compilerOf } from './use_compiler.ts';

/** A row of runtime data, bound in context field by field. */
export type RowValues = Readonly<Record<string, unknown>>;

/** A row's identity across updates: its index or a caller-provided key. */
type RowKey = number | string;

/**
 * The context bindings of one row: a {@link ValueBinding} per field, which
 * the owning {@link RowScopes} sets to the field's latest value.
 *
 * Expressions compiled with {@link compile} read the fields through a context
 * overlay, so `@expr/get_context` and `@expr/handlebars` see the same names as
 * under an `@expr/context` `extend` of the row. A new value for a field emits
 * through its binding, and the compiled instances keep their state.
 */
export class RowScope {
  /** The field names, in the row's key order. */
  private readonly fields: readonly string[];
  /** Each field's binding, by field name; also the compile context. */
  private readonly bindings: Map<string, ValueBinding<unknown>>;
  private readonly hooks: Hooks;
  private compileFunction: CompileFn | null = null;
  private extendEntries: ContextExtend | null = null;

  constructor(hooks: Hooks, fields: readonly string[], row: RowValues) {
    this.fields = fields;
    this.bindings = new Map(fields.map((field) => [field, new ValueBinding(row[field])]));
    this.hooks = hooks;
  }

  /**
   * An `extend` map that binds the row's fields with `@expr/raw`, for a
   * `@block/context` that renders a block per row. Its identity is stable for
   * the scope's lifetime, so the block keeps its context entries.
   */
  get extend(): ContextExtend {
    this.extendEntries ??= Object.fromEntries(
      Array.from(this.bindings, ([field, binding]) => [field, { '@expr/raw': binding }]),
    );
    return this.extendEntries;
  }

  /** The binding of `field`, or `undefined` when the row has no such field. */
  field(field: string): Observable<unknown> | undefined {
    return this.bindings.get(field);
  }

  /**
   * Compiles `expression` under `key` in the row's hooks scope, with the row's
   * fields bound in context. Repeated calls with the same input return the
   * same observable.
   */
  compile<T>(key: string, expression: BindableInput<T>): Observable<T> {
    this.compileFunction ??= compilerOf(this.hooks);
    return this.compileFunction(key, expression, this.bindings);
  }

  /** Whether `fields` lists the same field names as this scope, in the same order. */
  hasFields(fields: readonly string[]): boolean {
    return depsEqual(fields, this.fields);
  }

  /** Sets each field's binding to its value in `row`. */
  set(row: RowValues): void {
    for (const [field, binding] of this.bindings) {
      binding.set(row[field]);
    }
  }
}

/**
 * The {@link RowScope} of each row of a block's runtime data, keyed by row
 * index or by the caller's key for the row. See {@link useRowScopes}.
 */
export class RowScopes {
  /** One scope per row. The array changes identity only when a scope is created or removed. */
  scopes: readonly RowScope[] = [];
  private readonly pool: ScopePool<RowKey>;
  /** The scope of each row, by the row's key. */
  private byKey = new Map<RowKey, RowScope>();
  /** The batch of the hooks scope; {@link update} sets the bindings in one run of it. */
  private readonly batch: UpdateBatch;
  private rows: readonly RowValues[] | null = null;
  private keys: readonly string[] | null = null;

  constructor(pool: ScopePool<RowKey>, batch: UpdateBatch) {
    this.pool = pool;
    this.batch = batch;
  }

  /**
   * Sets the scopes to `rows`. A row uses `keys[index]` as its key, or its
   * index when `keys` is `null`. Keys must be unique. A row keeps its scope
   * when its key and field names remain unchanged; its bindings receive the
   * new values. A new key or changed field names creates a scope and disposes
   * the previous instances under that key. Removed keys dispose their scopes.
   *
   * The bindings are set in one run of the batch, so an expression that reads
   * several fields, or several rows, computes once from the new values.
   */
  update(rows: readonly RowValues[], keys: readonly string[] | null): void {
    if (rows === this.rows && keys === this.keys) {
      return;
    }
    this.rows = rows;
    this.keys = keys;
    const previous = this.byKey;
    const byKey = new Map<RowKey, RowScope>();
    const scopes: RowScope[] = [];
    this.batch.run(() => {
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        const key = keys ? keys[index] : index;
        const fields = Object.keys(row);
        let scope = previous.get(key);
        if (scope !== undefined && scope.hasFields(fields)) {
          scope.set(row);
        } else {
          // A new `fields` array is a new occupant, which resets the hooks scope
          // and disposes the instances compiled against the previous bindings.
          scope = new RowScope(this.pool.acquire(key, fields), fields, row);
        }
        byKey.set(key, scope);
        scopes.push(scope);
      }
    });
    this.byKey = byKey;
    // Every row holds a scope, so the pool holds a removed key only when it
    // holds more scopes than there are rows, or when a key replaced another.
    if (keys !== null || this.pool.size > rows.length) {
      this.pool.prune((key) => byKey.has(key));
    }
    if (!depsEqual(scopes, this.scopes)) {
      this.scopes = scopes;
    }
  }

  /**
   * The latest value of each of `outputs`, as one array, like `combineLatest`.
   * The combination holds the values that {@link update} causes until the
   * batch has settled every row, so a refresh of `n` rows emits once instead of
   * `n` times. Without outputs, it emits an empty array.
   */
  combine<T>(outputs: readonly Observable<T>[]): Observable<T[]> {
    return new Observable<T[]>((subscriber) =>
      new Combination(this.batch, null, outputs, false, subscriber).start(),
    );
  }

  dispose(): void {
    this.pool.dispose();
    this.byKey = new Map();
    this.scopes = [];
  }
}

/**
 * Binds each row of `rows` in a {@link RowScope} of its own, so expressions
 * and blocks compiled once per row receive later values of the row through
 * context bindings instead of being rebuilt.
 *
 * A row keeps its scope while its key remains: `keys[index]`, or its index
 * when `keys` is `null`. Passing the same `rows` and `keys` references again
 * does nothing.
 */
export function useRowScopes(
  rows: readonly RowValues[],
  keys: readonly string[] | null = null,
): RowScopes {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<RowScopes>('row_scopes');
  if (!slot.state) {
    const created = new RowScopes(new ScopePool<RowKey>(hooks, slot.key, false), hooks.batch);
    slot.state = created;
    const cleanup = (): void => created.dispose();
    slot.cleanup = cleanup;
  }
  slot.state.update(rows, keys);
  return slot.state;
}
