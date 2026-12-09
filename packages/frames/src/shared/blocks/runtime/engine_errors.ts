import type { Observable } from 'rxjs';
import { describeError } from '@noemata/std/error.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AbstractNode } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { locateDocumentIssue } from '../../store/locate_document_issue.ts';
import type { FrameValidationIssue } from '../../store/frame_store_errors.ts';
import type { SourceLocatableDocument } from '../../document/source_document.ts';

/**
 * Reducers and the engine throw this signal to suspend a node. The engine
 * marks the node suspended, preserves its previous result, and schedules a
 * re-render when `promise` resolves, if a promise is provided.
 *
 * When `promise` is `null`, the engine creates no zone task. Another source,
 * such as a zone invalidation from `useState`, must trigger the re-render.
 *
 * Outside a render cycle, `SuspensionRetry` (`suspension_retry.ts`) waits for
 * `promise` to settle or for `retry$` to emit when no promise is provided.
 *
 * This class is a control-flow signal rather than an `Error`, like the value
 * thrown by React's `use()`.
 */
export class BlockSuspendSignal {
  readonly promise: Promise<unknown> | null;
  /**
   * Emits when a retry can progress if `promise` is absent. The engine waits
   * for zone invalidation and ignores this observable. `null` means a retry
   * outside a render cycle has no retry source.
   */
  readonly retry$: Observable<unknown> | null;

  constructor(promise: Promise<unknown> | null = null, retry$: Observable<unknown> | null = null) {
    this.promise = promise;
    this.retry$ = retry$;
  }

  static is(value: unknown): value is BlockSuspendSignal {
    return value instanceof BlockSuspendSignal;
  }
}

/**
 * Wraps an error from an expression instance, either thrown synchronously by
 * `next` or delivered by its output. Carries the originating `@expr/...` object
 * so the engine can resolve the error's source location in the frame.
 */
export class ExpressionError extends Error {
  readonly expression: AbstractExpression;

  constructor(expression: AbstractExpression, options: { cause: unknown }) {
    const inner = options.cause instanceof Error ? options.cause.message : String(options.cause);
    super(inner, { cause: options.cause });
    this.name = 'ExpressionError';
    this.expression = expression;
  }

  static is(value: unknown): value is ExpressionError {
    return value instanceof ExpressionError;
  }

  /**
   * Returns `error` when it is a suspension or already an `ExpressionError`,
   * and otherwise an `ExpressionError` for `expression` caused by `error`.
   */
  static attribute(expression: AbstractExpression, error: unknown): unknown {
    return BlockSuspendSignal.is(error) || ExpressionError.is(error)
      ? error
      : new ExpressionError(expression, { cause: error });
  }
}

export class RuntimeError extends Error {
  /** Authored file position, absent for synthetic nodes without a source document. */
  readonly source: Pick<FrameValidationIssue, 'path' | 'line' | 'column'> | null;
  /** JSON pointer to the offending fragment in the source document, when resolvable. */
  readonly pointer: string | null;
  /**
   * Concise, readable id of the node that errored — the nearest declared-id
   * alias plus the positional remainder (e.g. `token_cost/body/0`), or the raw
   * positional node id when no ancestor is aliased.
   */
  readonly readablePath: string;
  /**
   * The root cause's message, without the source snippet {@link Error.message}
   * appends — for reports that must not carry document text, such as a span.
   */
  readonly summary: string;
  readonly node: AbstractNode | null;

  constructor(options: {
    document?: SourceLocatableDocument;
    pointer: string | null;
    readablePath: string;
    node: AbstractNode | null;
    cause?: Error;
  }) {
    // Unwrap the cause so a block that batches values (e.g. `@block/table`)
    // shows the real failure, not an `AggregateError` summary like
    // "N async values rejected". See `describeError`.
    const summary = describeError(options.cause, 'Runtime error');

    const message =
      options.pointer && options.document
        ? `${summary}\n\n${options.document.formatSnippet(options.pointer)}\n\n`
        : summary;

    super(message, { cause: options.cause });
    this.source = options.document
      ? locateDocumentIssue(
          options.document,
          { pointer: options.pointer ?? '', message: summary },
          false,
        )
      : null;
    this.summary = summary;
    this.pointer = options.pointer;
    this.node = options.node;
    this.readablePath = options.readablePath;
  }

  static is(error: unknown): error is RuntimeError {
    return error instanceof RuntimeError;
  }
}

/**
 * Wraps a failure from one expression in a fan-out with the authored position
 * it came from, so `marks[1].x` beats an unlocated "column not found".
 *
 * The original is kept as `cause` — the engine walks the chain to the
 * `ExpressionError` that locates the offending fragment in the source document,
 * so wrapping never costs the source pointer.
 */
export class ExpressionPathError extends Error {
  /** Structural path to the failing position, e.g. `marks[1].x` or `case:0`. */
  readonly path: string;

  constructor(path: string, options: ErrorOptions) {
    const detail = options.cause instanceof Error ? options.cause.message : String(options.cause);
    super(`\`${path}\`: ${detail}`, options);
    this.name = 'ExpressionPathError';
    this.path = path;
  }

  static is(error: unknown): error is ExpressionPathError {
    return error instanceof ExpressionPathError;
  }
}
