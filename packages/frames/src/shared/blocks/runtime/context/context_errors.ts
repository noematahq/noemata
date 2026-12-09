import type { ContextKeyLike } from './context_key.ts';
import { formatContextKey } from './context_key.ts';
import type { Context, ContextDebugInfo } from './context.ts';
import type { ReadableContext } from './readable_context.ts';

export class ContextKeyAlreadyDeclaredError extends Error {
  private readonly _context: Context;

  constructor(key: ContextKeyLike, context: Context) {
    super(`Context key "${formatContextKey(key)}" is already declared in this context`);
    this.name = 'ContextKeyAlreadyDeclaredError';
    this._context = context;
  }

  get context(): ContextDebugInfo {
    return this._context.debug();
  }

  static is(error: unknown): error is ContextKeyAlreadyDeclaredError {
    return error instanceof ContextKeyAlreadyDeclaredError;
  }
}

export class ContextSetComputedError extends Error {
  private readonly _context: Context;

  constructor(key: ContextKeyLike, context: Context) {
    super(`Cannot set() computed value "${formatContextKey(key)}" — computed values are read-only`);
    this.name = 'ContextSetComputedError';
    this._context = context;
  }

  get context(): ContextDebugInfo {
    return this._context.debug();
  }

  static is(error: unknown): error is ContextSetComputedError {
    return error instanceof ContextSetComputedError;
  }
}

/**
 * Where a {@link CircularContextExtendError} was raised — enough to find the
 * offending `@block/context` from a console message alone, without a repro.
 */
export interface CircularContextExtendSite {
  /** Frame id in scope (e.g. `services/checkout`), when resolvable. */
  frame: string | undefined;
  /** Every key the cycling context declares, so the context itself is identifiable. */
  keys: readonly string[];
}

export class CircularContextExtendError extends Error {
  /** The keys forming the cycle, in read order, closing on the first key. */
  readonly path: readonly string[];
  readonly site: CircularContextExtendSite;

  constructor(path: readonly string[], site: CircularContextExtendSite) {
    super(
      `Circular context extension: ${path.map((key) => `"${key}"`).join(' → ')} — ` +
        'extend entries may reference siblings, but not in a cycle. ' +
        `Declared by the context extending {${site.keys.join(', ')}}` +
        (site.frame === undefined ? '' : ` in frame "${site.frame}"`),
    );
    this.name = 'CircularContextExtendError';
    this.path = path;
    this.site = site;
  }

  static is(error: unknown): error is CircularContextExtendError {
    return error instanceof CircularContextExtendError;
  }
}

export class ContextKeyNotFoundError extends Error {
  private readonly _context: ReadableContext;

  constructor(key: ContextKeyLike, context: ReadableContext) {
    super(`Context key "${formatContextKey(key)}" is not declared in this context or any ancestor`);
    this.name = 'ContextKeyNotFoundError';
    this._context = context;
  }

  get context(): ContextDebugInfo {
    return this._context.debug();
  }

  static is(error: unknown): error is ContextKeyNotFoundError {
    return error instanceof ContextKeyNotFoundError;
  }
}
