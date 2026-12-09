import type { Observable } from 'rxjs';
import type { Context, ContextDebugInfo } from './context.ts';
import type { ContextKeyLike } from './context_key.ts';
import type { ReadableContext } from './readable_context.ts';

/**
 * The context view one `extend` entry's expression compiles against: every
 * key resolves on the declaring context — siblings included, via their
 * pre-declared slots — except the entry's **own** key, which resolves from
 * the ancestors. Own-name reads keep meaning "the enclosing scope's value"
 * (`x: { "@expr/get_context": "x" }` pins the outer `x`) instead of
 * recursing into the slot the entry itself is about to fill.
 */
export class EntryScope implements ReadableContext {
  private readonly context: Context;
  private readonly ownKey: string;

  constructor(context: Context, ownKey: string) {
    this.context = context;
    this.ownKey = ownKey;
  }

  get<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>> {
    if (key === this.ownKey) {
      return this.context.getFromAncestors<T>(key);
    }
    return this.context.get<T>(key);
  }

  value$<T = unknown>(key: ContextKeyLike<T>): Observable<T> {
    if (key === this.ownKey) {
      return this.context.valueFromAncestors$<T>(key);
    }
    return this.context.value$<T>(key);
  }

  has(key: ContextKeyLike): boolean {
    if (key === this.ownKey) {
      return this.context.hasInAncestors(key);
    }
    return this.context.has(key);
  }

  resolveOwner(key: ContextKeyLike): Context | null {
    return key === this.ownKey
      ? this.context.resolveAncestorOwner(key)
      : this.context.resolveOwner(key);
  }

  createChild(scope?: ReadableContext): ReadableContext {
    return this.context.createChild(scope);
  }

  debug(): ContextDebugInfo {
    return this.context.debug();
  }
}
