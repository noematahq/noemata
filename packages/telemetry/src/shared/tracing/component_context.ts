import { type Context, context, createContextKey, type Span, trace } from '@opentelemetry/api';
import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';
import { ATTR_NOEMATA_COMPONENT, NOEMATA_COMPONENTS, type NoemataComponent } from '../semconv.ts';

const COMPONENT_KEY = createContextKey('noemata.component');
const WORKFLOW_KEY = createContextKey('noemata.workflow.ref');

/**
 * Run everything `fn` does under `component`, so every span and log record it
 * produces (synchronously, and across the async boundaries the context manager
 * propagates) carries {@link ATTR_NOEMATA_COMPONENT}, and every database
 * statement it issues reports the component in its `log_comment`.
 *
 * Entered at the places where work of one kind begins: a scheduler tick or
 * pull, a workflow run, a start-up step. HTTP requests are not entered here —
 * the server span is stamped `api` when it starts, and descendants inherit it
 * through {@link componentOf}'s span fallback, which survives the emitter
 * re-binding a request's body parsing goes through.
 */
export function withComponentContext<T>(component: NoemataComponent, fn: () => T): T {
  return context.with(componentContext(context.active(), component), fn);
}

/** `ctx` with `component` as its ambient component, for a caller that runs its own `context.with`. */
export function componentContext(ctx: Context, component: NoemataComponent): Context {
  return ctx.setValue(COMPONENT_KEY, component);
}

/**
 * Run everything `fn` does on behalf of the workflow `ref`, so every database
 * statement it issues names the workflow in its `log_comment` and
 * `system.query_log` can attribute CPU and I/O to one workflow. Entered where
 * a workflow run starts, inside the `workflow` component.
 */
export function withWorkflowContext<T>(ref: string, fn: () => T): T {
  return context.with(context.active().setValue(WORKFLOW_KEY, ref), fn);
}

/** Returns the workflow ref associated with `ctx`, if any. */
export function workflowRefOf(ctx: Context): string | undefined {
  const value = ctx.getValue(WORKFLOW_KEY);
  return typeof value === 'string' ? value : undefined;
}

/** Returns the workflow ref associated with the active context, if any. */
export function activeWorkflowRef(): string | undefined {
  return workflowRefOf(context.active());
}

/**
 * The component work under `ctx` is attributed to: the ambient key when one is
 * set, else the component the span in `ctx` was stamped with. The second
 * source is what lets a child span (a database statement under an `api` server
 * span) resolve its component from the parent alone.
 */
export function componentOf(ctx: Context): NoemataComponent | undefined {
  const value = ctx.getValue(COMPONENT_KEY);
  if (isComponent(value)) {
    return value;
  }
  return spanComponent(trace.getSpan(ctx));
}

/** {@link componentOf} the active context. */
export function activeComponent(): NoemataComponent | undefined {
  return componentOf(context.active());
}

/**
 * The component a span was stamped with. The SDK's span keeps its attributes
 * readable; the API's `Span` type does not declare them, and a non-recording
 * span (a remote parent, a sampled-out span) has none.
 */
function spanComponent(span: Span | undefined): NoemataComponent | undefined {
  const attributes = (span as { attributes?: Record<string, unknown> } | undefined)?.attributes;
  const value = attributes?.[ATTR_NOEMATA_COMPONENT];
  return isComponent(value) ? value : undefined;
}

function isComponent(value: unknown): value is NoemataComponent {
  return typeof value === 'string' && (NOEMATA_COMPONENTS as readonly string[]).includes(value);
}

/**
 * Stamps {@link ATTR_NOEMATA_COMPONENT} onto every log record emitted under a
 * component, by ambient key or by the active span's stamp. Logs are their own
 * SDK pipeline, so the span processor that does the same job for spans never
 * sees them.
 */
export class ComponentLogRecordProcessor implements LogRecordProcessor {
  onEmit(logRecord: SdkLogRecord, ctx?: Context): void {
    // `ctx` is empty when the logger was obtained with `include_trace_context:
    // false`, so fall back to the active context rather than dropping it.
    const component = componentOf(ctx ?? context.active());
    if (component !== undefined) {
      logRecord.setAttribute(ATTR_NOEMATA_COMPONENT, component);
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
