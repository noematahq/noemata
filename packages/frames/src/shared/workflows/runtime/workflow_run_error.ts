import { hasAbortCause } from '@noemata/std/abort.ts';
import { METER_SCOPE_FRAMES, recordException, type NodeTelemetryContext } from '@noemata/telemetry';
import {
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_NODE_PATH,
  ATTR_NOEMATA_SOURCE_PATH,
  ATTR_NOEMATA_SOURCE_POINTER,
} from '@noemata/telemetry/semconv';
import { ExpressionError, RuntimeError } from '../../blocks/runtime/engine_errors.ts';
import type { FrameRuntime } from '../../db/frame_runtime.ts';
import type { SourceLocatableDocument } from '../../document/source_document.ts';
import {
  extendedTemplateDocuments,
  type TemplateRegistry,
} from '../../templates/template_registry.ts';

/**
 * Wraps `caught` in the {@link RuntimeError} reported by a run and records the
 * error as an exception unless its cause is an abort. The error points to the
 * first `@expr/*` fragment on the cause chain found in a run document.
 */
export function workflowRunError(
  caught: unknown,
  run: { runtime: FrameRuntime; templates: TemplateRegistry; telemetry: NodeTelemetryContext },
): RuntimeError {
  const cause = caught instanceof Error ? caught : new Error(String(caught), { cause: caught });
  const source = expressionSource(cause, runDocuments(run.runtime, run.templates));
  const error = new RuntimeError({
    document: source?.document,
    pointer: source?.pointer ?? null,
    node: null,
    cause,
    readablePath: run.telemetry.nodePath(),
  });
  if (!hasAbortCause(error)) {
    recordException(error, METER_SCOPE_FRAMES, {
      'exception.type': cause.name,
      'exception.stacktrace': cause.stack ?? '',
      [ATTR_NOEMATA_NODE_ID]: run.telemetry.nodeId,
      [ATTR_NOEMATA_NODE_PATH]: error.readablePath,
      ...(source && { [ATTR_NOEMATA_SOURCE_PATH]: source.document.path }),
      ...(source && { [ATTR_NOEMATA_SOURCE_POINTER]: source.pointer }),
    });
  }
  return error;
}

/** Returns the runtime documents and loaded template documents for a run. */
function runDocuments(
  runtime: FrameRuntime,
  templates: TemplateRegistry,
): SourceLocatableDocument[] {
  const documents = new Set<SourceLocatableDocument>(runtime.frame.document.sourceDocuments());
  for (const entry of [
    ...runtime.frame.contextDocuments,
    ...extendedTemplateDocuments(templates),
  ]) {
    for (const document of entry.document.sourceDocuments()) {
      documents.add(document);
    }
  }
  return [...documents];
}

/**
 * Finds the shallowest {@link ExpressionError} in `caught`'s cause and
 * `AggregateError.errors` graph whose expression occurs in `documents`.
 */
function expressionSource(
  caught: Error,
  documents: readonly SourceLocatableDocument[],
): { document: SourceLocatableDocument; pointer: string } | null {
  const queue: unknown[] = [caught];
  const visited = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (current !== null && typeof current === 'object') {
      if (visited.has(current)) {
        continue;
      }
      visited.add(current);
    }
    if (ExpressionError.is(current)) {
      for (const document of documents) {
        const pointer = document.getPointer(current.expression);
        if (pointer !== undefined) {
          return { document, pointer };
        }
      }
    }
    if (current instanceof AggregateError) {
      queue.push(...current.errors);
    }
    if (current instanceof Error && current.cause != null) {
      queue.push(current.cause);
    }
  }
  return null;
}
