/**
 * Wrap an existing Error so logs show where it was *handled* (new stack) while
 * still preserving where it was *created* (via `cause`).
 *
 * This is useful in async-heavy code (Fastify hooks, callbacks, queues) where the
 * original stack often only includes the throw site + async boundary frames.
 */
export function wrapError<T extends Error>(error: T): T {
  // Exclude this helper from the stack when supported (V8 / Node).
  if (typeof Error.captureStackTrace === 'function') {
    Error.captureStackTrace(error, wrapError);
  }

  return error;
}

/**
 * Return an `Error` unchanged or convert another thrown value to `Error(String(value))`.
 */
export function ensureError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Collect distinct, non-empty messages from an error, its causes, and
 * `AggregateError` members. For each branch, use the first non-empty message.
 * Skip aggregate summaries when member errors are available. Ignore duplicate
 * messages and repeated error objects.
 */
export function collectErrorMessages(error: unknown): string[] {
  const messages: string[] = [];
  const seenMessages = new Set<string>();
  const visited = new Set<unknown>();

  const walk = (node: unknown): void => {
    if (node == null) {
      return;
    }
    if (typeof node === 'object') {
      if (visited.has(node)) {
        return;
      }
      visited.add(node);
    }
    if (node instanceof AggregateError && node.errors.length > 0) {
      for (const inner of node.errors) {
        walk(inner);
      }
      return;
    }
    if (node instanceof Error) {
      const message = node.message.trim();
      if (message === '' && node.cause != null) {
        walk(node.cause);
        return;
      }
      if (message !== '' && !seenMessages.has(message)) {
        seenMessages.add(message);
        messages.push(message);
      }
      return;
    }
    const text = String(node).trim();
    if (text !== '' && !seenMessages.has(text)) {
      seenMessages.add(text);
      messages.push(text);
    }
  };

  walk(error);
  return messages;
}

/**
 * Return whether `predicate` matches the error, one of its causes, or an
 * `AggregateError` member. Repeated error objects are visited once.
 */
export function someError(error: unknown, predicate: (error: unknown) => boolean): boolean {
  const visited = new Set<unknown>();

  const walk = (node: unknown): boolean => {
    if (node == null) {
      return false;
    }
    if (typeof node === 'object') {
      if (visited.has(node)) {
        return false;
      }
      visited.add(node);
    }
    if (predicate(node)) {
      return true;
    }
    if (node instanceof AggregateError && node.errors.some((inner) => walk(inner))) {
      return true;
    }
    return node instanceof Error && walk(node.cause);
  };

  return walk(error);
}

/**
 * Render an error tree as a single human-readable string via
 * {@link collectErrorMessages}: the lone message when there is one, a bulleted
 * `"N errors:"` list when several distinct failures surface, or `fallback` when
 * nothing informative is found.
 */
export function describeError(error: unknown, fallback = 'Unknown error'): string {
  const messages = collectErrorMessages(error);
  if (messages.length === 0) {
    return fallback;
  }
  if (messages.length === 1) {
    return messages[0];
  }
  return `${messages.length} errors:\n${messages.map((message) => `  - ${message}`).join('\n')}`;
}
