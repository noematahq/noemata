import { SpanStatusCode, trace, type Context } from '@opentelemetry/api';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ATTR_NOEMATA_DB_CACHE } from '../semconv.ts';

/**
 * An in-memory query span shorter than this is left out of the export. Chosen
 * against live durations: it drops about 60% of the workflow runner's
 * in-memory spans and keeps the slower ones, which are where a slow plan or
 * executor contention shows. `noemata.db.in_memory.duration` still records
 * every execution.
 */
export const IN_MEMORY_EXPORT_MIN_DURATION_MS = 25;

/** The span name a subtree is held for until it ends; see {@link ExportElisionSpanProcessor}. */
const IN_MEMORY_QUERY_SPAN = 'noemata.in_memory_query';

/**
 * Whether a finished span goes to the exporter. A failed span always does: the
 * exception log record `withActiveSpan` emits names it. Otherwise, a query
 * served from the client's cache (`noemata.db.cache` = `hit` or `shared`) did
 * no database work of its own, and `db.client.operation.count` already counts
 * it by cache state. An in-memory query (`memory`) is kept only when it took at
 * least {@link IN_MEMORY_EXPORT_MIN_DURATION_MS}.
 */
function isExportedSpan(span: ReadableSpan): boolean {
  if (span.status.code === SpanStatusCode.ERROR) {
    return true;
  }
  const cache = span.attributes[ATTR_NOEMATA_DB_CACHE];
  if (cache === 'hit' || cache === 'shared') {
    return false;
  }
  if (cache === 'memory') {
    return durationMs(span) >= IN_MEMORY_EXPORT_MIN_DURATION_MS;
  }
  return true;
}

/** The spans started under one in-memory query span, held until that span ends. */
interface HeldSubtree {
  /** Spans in the subtree that have started and not ended, the root included. */
  open: number;
  /** Ended descendants waiting on the root's decision. */
  ended: ReadableSpan[];
  /** Set when the root ends: whether the subtree is exported. */
  exported?: boolean;
}

/**
 * Wraps an exporting processor and forwards only the spans
 * {@link isExportedSpan} keeps. Placed in front of the exporters and not in
 * front of the in-process capture, so the debug panel still lists cache hits
 * and fast in-memory queries.
 *
 * A dropped span takes its descendants with it, so a trace never holds a child
 * whose parent was never exported. A cache-served query span has no children.
 * An in-memory query span does (`worker.task`), and they end before it does, so
 * every span started under one is held until it ends and then forwarded or
 * dropped with it. A descendant that outlives its root follows the decision
 * already made.
 */
export class ExportElisionSpanProcessor implements SpanProcessor {
  /** Every span in a held subtree, by span id, to the id of that subtree's root. */
  private readonly rootOf = new Map<string, string>();
  private readonly subtrees = new Map<string, HeldSubtree>();
  private readonly exporter: SpanProcessor;

  constructor(exporter: SpanProcessor) {
    this.exporter = exporter;
  }

  onStart(span: Span, parentContext: Context): void {
    this.exporter.onStart(span, parentContext);
    const id = span.spanContext().spanId;
    const parentId = trace.getSpan(parentContext)?.spanContext().spanId;
    const root = parentId === undefined ? undefined : this.rootOf.get(parentId);
    if (root !== undefined) {
      this.rootOf.set(id, root);
      this.subtrees.get(root)!.open++;
    } else if (span.name === IN_MEMORY_QUERY_SPAN) {
      this.rootOf.set(id, id);
      this.subtrees.set(id, { open: 1, ended: [] });
    }
  }

  onEnd(span: ReadableSpan): void {
    const id = span.spanContext().spanId;
    const root = this.rootOf.get(id);
    if (root === undefined) {
      if (isExportedSpan(span)) {
        this.exporter.onEnd(span);
      }
      return;
    }
    this.rootOf.delete(id);
    const subtree = this.subtrees.get(root)!;
    subtree.open--;
    if (id === root) {
      subtree.exported = isExportedSpan(span);
      if (subtree.exported) {
        for (const descendant of subtree.ended) {
          this.exporter.onEnd(descendant);
        }
        this.exporter.onEnd(span);
      }
      subtree.ended = [];
    } else if (subtree.exported === undefined) {
      subtree.ended.push(span);
    } else if (subtree.exported) {
      this.exporter.onEnd(span);
    }
    if (subtree.open === 0) {
      this.subtrees.delete(root);
    }
  }

  forceFlush(): Promise<void> {
    return this.exporter.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.exporter.shutdown();
  }
}

function durationMs(span: ReadableSpan): number {
  const [seconds, nanos] = span.duration;
  return seconds * 1e3 + nanos / 1e6;
}
