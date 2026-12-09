import { of, throwError, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import noop from 'lodash-es/noop.js';
import { logs } from '@opentelemetry/api-logs';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { abortError } from '@noemata/std/abort.ts';
import { ATTR_NOEMATA_NODE_PATH } from '@noemata/telemetry/semconv';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { templatesDocumentKind } from '../../templates/templates_document_kind.ts';
import { contextDocument } from '../../templates/template_registry.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { createMockFrameRuntime } from '../nodes/testing/create_mock_db_runtime.ts';
import { useReadableContext } from './hooks/use_readable_context.ts';
import { useCompiler } from './hooks/use_compiler.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { RuntimeError } from './engine_errors.ts';
import type { SnapshotNode } from './snapshot.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from './expressions/expression_instance.ts';
import { SwitchedOutput } from './expressions/switched_output.ts';

/** Returns an instance class whose output follows `project(input)`. */
function projecting(project: (input: unknown) => Observable<unknown>): ExpressionInstanceClass {
  return class extends ExpressionInstance {
    readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

    next(input: unknown): void {
      this.output$.next(project(input));
    }

    dispose(): void {
      this.output$.complete();
    }
  };
}

const boomExpression = projecting((input) => {
  const msg = (input as { message?: string }).message ?? 'boom';
  return throwError(() => new Error(msg));
});

describe('Engine errors', () => {
  test('catches errors at node boundary', async () => {
    const onError = vi.fn();
    const engine = await createPreloadedEngine(
      {
        '@block/broken': () => {
          throw new Error('reducer exploded');
        },
      },
      onError,
    );
    const snapshot = await renderAndSettle(engine, { '@block/broken': {} });

    expect(snapshot.errorCount).toBe(1);
    expect(snapshot.root!.error).toBeDefined();
    expect(RuntimeError.is(snapshot.root!.error)).toBe(true);
    expect((snapshot.root!.error!.cause as Error).message).toBe('reducer exploded');
    expect(snapshot.root!.error!.readablePath).toBe('$/0');
    expect(fromExternalVariant(snapshot.root!.error!.node!).type).toBe('@block/broken');

    expect(onError).toHaveBeenCalledOnce();
    expect(RuntimeError.is(onError.mock.calls[0][0])).toBe(true);

    engine.dispose();
  });

  test('pointer resolves to nearest authored ancestor', async () => {
    const text = `{
  "page": {
    "@block/wrapper": { "value": 1 }
  }
}`;
    const frameDocument = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const page = (
      frameDocument.definition as unknown as {
        page: { '@block/wrapper': { value: number } };
      }
    ).page;

    const engine = await createTestEngine(
      {
        // Wrapper synthesizes a NEW block at runtime that isn't in the source map.
        '@block/wrapper': {
          reduce() {
            return { children: { '@block/broken': {} } };
          },
        },
        '@block/broken': {
          reduce() {
            throw new Error('boom');
          },
        },
      },
      undefined,
      noop,
      createMockFrameRuntime({ document: frameDocument }),
    );

    engine.render(page);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const findError = (node: SnapshotNode | null): RuntimeError | null => {
      if (!node) return null;
      if (node.error) return node.error;
      const children = node.props?.children;
      if (Array.isArray(children)) {
        for (const c of children) {
          const found = findError(c as SnapshotNode);
          if (found) return found;
        }
      } else if (children && typeof children === 'object' && 'type' in children) {
        return findError(children as SnapshotNode);
      }
      return null;
    };

    const error = findError(snapshot.root);
    expect(error).not.toBeNull();
    expect(error!.pointer).toBe('/page');
    expect(error!.source).toMatchObject({ path: '@frames/test.frame.json', line: 2 });
    expect(error!.readablePath).toMatch(/^\$/);

    engine.dispose();
  });

  test('pointer resolves a `@block/use` block against its template source', async () => {
    // The erroring block lives in a `*.templates.json`, pulled into the frame
    // via `@block/use`. Resolution must walk into the template document — the
    // frame document only knows the `@block/use` site — so the snippet points
    // at the authored block, not the coarse use ref.
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/use": { "ref": "@frames/shared.templates.json#/block/boom" }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const templatesDocument = MergedDocument.fromText(
      templatesDocumentKind,
      `{
  "templates": {
    "blocks": {
      "boom": { "reference": { "@block/boom": { "value": 1 } } }
    }
  }
}`,
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );

    const page = (
      frameDocument.definition as unknown as { page: { '@block/use': { ref: string } } }
    ).page;
    const boomFragment = (
      templatesDocument.definition.templates as unknown as {
        blocks: { boom: { reference: object } };
      }
    ).blocks.boom.reference;
    const expectedPointer = templatesDocument.getPointer(boomFragment);
    expect(expectedPointer).toBeDefined();

    const engine = await createTestEngine(
      {
        '@block/boom': {
          reduce() {
            throw new Error('boom');
          },
        },
      },
      undefined,
      noop,
      createMockFrameRuntime({
        document: frameDocument,
        contextDocuments: [
          contextDocument(
            '@frames/shared.templates.json',
            templatesDocument.definition.templates,
            templatesDocument,
          ),
        ],
      }),
    );

    engine.render(page);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const findError = (node: SnapshotNode | null): RuntimeError | null => {
      if (!node) return null;
      if (node.error) return node.error;
      const children = node.props?.children;
      if (Array.isArray(children)) {
        for (const c of children) {
          const found = findError(c as SnapshotNode);
          if (found) return found;
        }
      } else if (children && typeof children === 'object' && 'type' in children) {
        return findError(children as SnapshotNode);
      }
      return null;
    };

    const error = findError(snapshot.root);
    expect(error).not.toBeNull();
    // The pointer (and its formatted snippet) come from the templates document,
    // not the frame's `@block/use` site.
    expect(error!.pointer).toBe(expectedPointer);
    expect(error!.source).toMatchObject({
      path: templatesDocument.path,
      line: templatesDocument.getLocation(expectedPointer!)!.line,
    });
    expect(error!.message).toContain('@block/boom');

    engine.dispose();
  });

  test('pointer is null when no source map is provided', async () => {
    const engine = await createPreloadedEngine(
      {
        '@block/broken': () => {
          throw new Error('no map');
        },
      },
      noop,
    );
    const snapshot = await renderAndSettle(engine, { '@block/broken': {} });

    expect(snapshot.root!.error!.pointer).toBeNull();
    expect(snapshot.root!.error!.readablePath).toBe('$/0');

    engine.dispose();
  });

  test('expressionSourcePath points at the offending @expr/* fragment', async () => {
    const text = `{
  "page": {
    "@block/text": {
      "value": { "@expr/boom": { "message": "kaboom" } }
    }
  }
}`;
    const frameDocument = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const page = (
      frameDocument.definition as unknown as {
        page: { '@block/text': { value: object } };
      }
    ).page;

    const engine = await createTestEngine(
      {
        '@block/text': {
          reduce(props: Record<string, unknown>) {
            const compilationContext = useReadableContext();
            const compile = useCompiler();
            const value$ = compile(props['value'] as object, compilationContext);
            const value = useAsyncValue(useObservable(value$));
            return { children: null, element: { '@element/text': { value } } } as never;
          },
        },
      },
      {
        '@expr/boom': boomExpression,
        '@expr/ok': projecting(() => of('ok')),
      },
      noop,
      createMockFrameRuntime({ document: frameDocument }),
    );

    engine.render(page);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const error = snapshot.root!.error;
    expect(error).toBeDefined();
    expect(error!.pointer).toBe('/page/@block~1text/value');
    expect(error!.message).toContain('kaboom');
    // Snippet should reference the expression's line, not just the block's
    expect(error!.message).toContain('@expr/boom');

    engine.dispose();
  });

  test('expression pointer resolves against a @block/use template source', async () => {
    // The offending `@expr/*` lives in a `*.templates.json`, pulled in via
    // `@block/use`. Resolution must search the template document too — the frame
    // document only knows the use ref — so the snippet points at the expression.
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/use": { "ref": "@frames/shared.templates.json#/block/boomtext" }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const templatesDocument = MergedDocument.fromText(
      templatesDocumentKind,
      `{
  "templates": {
    "blocks": {
      "boomtext": {
        "reference": { "@block/text": { "value": { "@expr/boom": { "message": "kaboom" } } } }
      }
    }
  }
}`,
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );

    const page = (frameDocument.definition as unknown as { page: { '@block/use': object } }).page;
    const valueFragment = (
      templatesDocument.definition.templates as unknown as {
        blocks: { boomtext: { reference: { '@block/text': { value: object } } } };
      }
    ).blocks.boomtext.reference['@block/text'].value;
    const expectedPointer = templatesDocument.getPointer(valueFragment);
    expect(expectedPointer).toBeDefined();

    const engine = await createTestEngine(
      {
        '@block/text': {
          reduce(props: Record<string, unknown>) {
            const compilationContext = useReadableContext();
            const compile = useCompiler();
            const value$ = compile(props['value'] as object, compilationContext);
            const value = useAsyncValue(useObservable(value$));
            return { children: null, element: { '@element/text': { value } } } as never;
          },
        },
      },
      {
        '@expr/boom': boomExpression,
      },
      noop,
      createMockFrameRuntime({
        document: frameDocument,
        contextDocuments: [
          contextDocument(
            '@frames/shared.templates.json',
            templatesDocument.definition.templates,
            templatesDocument,
          ),
        ],
      }),
    );

    engine.render(page);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const findError = (node: SnapshotNode | null): RuntimeError | null => {
      if (!node) return null;
      if (node.error) return node.error;
      const children = node.props?.children;
      if (Array.isArray(children)) {
        for (const c of children) {
          const found = findError(c as SnapshotNode);
          if (found) return found;
        }
      } else if (children && typeof children === 'object' && 'type' in children) {
        return findError(children as SnapshotNode);
      }
      return null;
    };

    const error = findError(snapshot.root);
    expect(error).not.toBeNull();
    expect(error!.pointer).toBe(expectedPointer);
    expect(error!.source).toMatchObject({
      path: templatesDocument.path,
      line: templatesDocument.getLocation(expectedPointer!)!.line,
    });
    expect(error!.message).toContain('kaboom');
    expect(error!.message).toContain('@expr/boom');

    engine.dispose();
  });

  test('expression pointer resolves a templated expression against its template source', async () => {
    // The offending expression is itself a template, pulled in via `@expr/use`
    // from a `*.templates.json` — not an inline expression inside a templated
    // block. Resolution must still land on the expression in the template file.
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/text": {
      "value": { "@expr/use": "@frames/shared.templates.json#/expr/boom" }
    }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const templatesDocument = MergedDocument.fromText(
      templatesDocumentKind,
      `{
  "templates": {
    "expressions": {
      "boom": { "reference": { "@expr/literal": "kaboom" } }
    }
  }
}`,
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );

    const page = (frameDocument.definition as unknown as { page: { '@block/text': object } }).page;
    const boomExpr = (
      templatesDocument.definition.templates as unknown as {
        expressions: { boom: { reference: object } };
      }
    ).expressions.boom.reference;
    const expectedPointer = templatesDocument.getPointer(boomExpr);
    expect(expectedPointer).toBeDefined();

    const engine = await createTestEngine(
      {
        '@block/text': {
          reduce(props: Record<string, unknown>) {
            const compilationContext = useReadableContext();
            const compile = useCompiler();
            const value$ = compile(props['value'] as object, compilationContext);
            const value = useAsyncValue(useObservable(value$));
            return { children: null, element: { '@element/text': { value } } } as never;
          },
        },
      },
      {
        '@expr/literal': projecting((input) =>
          input === 'kaboom' ? throwError(() => new Error(input)) : of(input),
        ),
      },
      noop,
      createMockFrameRuntime({
        document: frameDocument,
        contextDocuments: [
          contextDocument(
            '@frames/shared.templates.json',
            templatesDocument.definition.templates,
            templatesDocument,
          ),
        ],
      }),
    );

    engine.render(page);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const findError = (node: SnapshotNode | null): RuntimeError | null => {
      if (!node) return null;
      if (node.error) return node.error;
      const children = node.props?.children;
      if (Array.isArray(children)) {
        for (const c of children) {
          const found = findError(c as SnapshotNode);
          if (found) return found;
        }
      } else if (children && typeof children === 'object' && 'type' in children) {
        return findError(children as SnapshotNode);
      }
      return null;
    };

    const error = findError(snapshot.root);
    expect(error).not.toBeNull();
    expect(error!.pointer).toBe(expectedPointer);
    expect(error!.source).toMatchObject({
      path: templatesDocument.path,
      line: templatesDocument.getLocation(expectedPointer!)!.line,
    });
    expect(error!.message).toContain('kaboom');
    expect(error!.message).toContain('@expr/literal');

    engine.dispose();
  });

  test('error in child does not affect parent', async () => {
    const engine = await createPreloadedEngine(
      {
        '@block/parent': () => ({
          '@element/parent': {
            status: 'ok',
            children: [{ '@block/broken': {} }],
          },
        }),
        '@block/broken': () => {
          throw new Error('child failed');
        },
      },
      noop,
    );
    const snapshot = await renderAndSettle(engine, { '@block/parent': {} });

    expect(snapshot.root!.props).toMatchObject({ status: 'ok' });
    expect(snapshot.errorCount).toBe(1);

    const child = (snapshot.root!.props!.children as SnapshotNode[])[0];
    expect(child.error).toBeDefined();
    expect((child.error!.cause as Error).message).toBe('child failed');

    engine.dispose();
  });

  test('error clears on successful re-render via new root', async () => {
    let shouldThrow = true;
    const engine = await createPreloadedEngine(
      {
        '@block/flaky': () => {
          if (shouldThrow) {
            throw new Error('flaky');
          }
          return { '@element/flaky': { status: 'recovered' } };
        },
      },
      noop,
    );

    let snapshot = await renderAndSettle(engine, { '@block/flaky': {} });
    expect(snapshot.errorCount).toBe(1);

    shouldThrow = false;
    snapshot = await renderAndSettle(engine, { '@block/flaky': {} });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root!.props).toEqual({ status: 'recovered' });

    engine.dispose();
  });
});

// The unwrapping itself (AggregateError, empty-message descent, cycle safety) is
// covered in @noemata/std error.test.ts; these check that RuntimeError wires its
// head through it.
describe('RuntimeError message', () => {
  /** Build a pointer-less RuntimeError so `.message` is exactly its head. */
  const head = (cause: Error | undefined): string =>
    new RuntimeError({ pointer: null, readablePath: 'n', node: null, cause }).message;

  test('uses a plain cause message verbatim', () => {
    expect(head(new Error('boom'))).toBe('boom');
  });

  test('falls back to "Runtime error" when there is no cause', () => {
    expect(head(undefined)).toBe('Runtime error');
  });

  test('surfaces the real error behind an AggregateError summary', () => {
    // What `useAsyncValue` throws when a block batches several values derived
    // from one failing query: a summary that buries the real child errors.
    const cause = new AggregateError(
      [new Error('Illegal type String'), new Error('Illegal type String')],
      '2 async values rejected',
    );
    expect(head(cause)).toBe('Illegal type String');
  });

  test('keeps the summary free of the source snippet the message appends', () => {
    const document = MergedDocument.fromText(
      frameDocumentKind,
      '{ "body": [{ "@block/text": "hi" }] }',
      {
        path: '@frames/test.frame.json',
        cached: testInterning.cached,
      },
    );
    const error = new RuntimeError({
      document,
      pointer: '/body/0',
      readablePath: 'token_cost',
      node: null,
      cause: new Error('Unknown identifier nope'),
    });
    expect(error.message).toContain('@block/text');
    expect(error.summary).toBe('Unknown identifier nope');
  });
});

describe('Engine error telemetry', () => {
  let exporter: InMemoryLogRecordExporter;

  beforeEach(() => {
    // Another file in this worker may have registered a global provider via
    // `initBrowserTelemetry` (first-write-wins); clear it so ours lands.
    logs.disable();
    exporter = new InMemoryLogRecordExporter();
    logs.setGlobalLoggerProvider(
      new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: exporter })] }),
    );
  });

  afterEach(() => {
    logs.disable();
  });

  test('emits one exception log per errored episode, with node context', async () => {
    const engine = await createPreloadedEngine({
      '@block/broken': () => {
        throw new Error('reducer exploded');
      },
    });
    const root = { '@block/broken': {} };
    await renderAndSettle(engine, root);

    const records = exporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(String(records[0].body)).toContain('reducer exploded');
    expect(records[0].attributes).toMatchObject({
      'exception.type': 'Error',
      [ATTR_NOEMATA_NODE_PATH]: '$/0',
    });

    // A new root render clears errors, so a persisting failure re-emits.
    await renderAndSettle(engine, root);
    expect(exporter.getFinishedLogRecords()).toHaveLength(2);

    engine.dispose();
  });

  test('firstError reports the error an errored node holds, and clears with it', async () => {
    const engine = await createPreloadedEngine({
      '@block/broken': () => {
        throw new Error('reducer exploded');
      },
    });
    await renderAndSettle(engine, { '@block/broken': {} });

    const error = engine.firstError();
    expect({ path: error?.readablePath, cause: (error?.cause as Error).message }).toEqual({
      path: '$/0',
      cause: 'reducer exploded',
    });

    // A render over a tree with nothing to fail leaves nothing to report.
    await renderAndSettle(engine, { '@block/fragment': {} });
    expect(engine.firstError()).toBeUndefined();

    engine.dispose();
  });

  test('does not emit for abort-caused errors', async () => {
    const engine = await createPreloadedEngine({
      '@block/aborted': () => {
        throw new Error('query failed', { cause: abortError() });
      },
    });
    const snapshot = await renderAndSettle(engine, { '@block/aborted': {} });

    // The node still errors structurally — only telemetry is suppressed.
    expect(snapshot.errorCount).toBe(1);
    expect(exporter.getFinishedLogRecords()).toHaveLength(0);

    engine.dispose();
  });

  test('buildRuntimeError emits for boundary-caught errors, suppressing aborts', async () => {
    const engine = await createPreloadedEngine({});
    await renderAndSettle(engine, { '@block/fragment': {} });

    engine.buildRuntimeError('$/0', new Error('render exploded'));
    engine.buildRuntimeError('$/0', abortError());

    const records = exporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(String(records[0].body)).toContain('render exploded');
    expect(records[0].attributes).toMatchObject({
      'exception.type': 'Error',
      [ATTR_NOEMATA_NODE_PATH]: '$/0',
    });

    engine.dispose();
  });
});
