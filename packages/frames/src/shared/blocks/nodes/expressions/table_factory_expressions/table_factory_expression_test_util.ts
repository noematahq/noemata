import type { FileContents } from '@noemata/cwd/file_system';
import type { Table } from '@noemata/table/table.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import type { FrameResolver, PageRuntime } from '../../../../db/frame_resolver.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import type { Snapshot } from '../../../runtime/snapshot.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import type { Reducer } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useContext } from '../../../runtime/hooks/use_context.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

export function tableProbe(capture: { table?: Table }): Reducer {
  return {
    reduce() {
      capture.table = useAsyncValue(useContext<Table>('result'));
      return elementResult({ '@element/probe': {} } as unknown as AbstractElement);
    },
  };
}

export function serializeTable(table: Table | undefined): Record<string, unknown>[] {
  return table ? [...table].map((row) => ({ ...row })) : [];
}

export async function evaluateTableFactory(expression: object): Promise<Table> {
  const capture: { table?: Table } = {};
  const engine = await createTestEngine({ '@block/probe': tableProbe(capture) });
  await renderAndSettle(engine, {
    '@block/context': {
      extend: { result: expression },
      block: { '@block/probe': {} },
    },
  });
  engine.dispose();
  return capture.table!;
}

/**
 * A frame resolver that answers every read with `contents` and records the
 * workspace paths it was asked for.
 */
export function recordingFrameResolver(
  runtime: PageRuntime,
  contents: FileContents,
): { frameResolver: FrameResolver; reads: string[] } {
  const reads: string[] = [];
  return {
    frameResolver: {
      ...frameRuntimeResolver(runtime),
      readFile: async (path: string) => {
        reads.push(path);
        return contents;
      },
    },
    reads,
  };
}

/**
 * Render a file-reading table factory whose file the resolver answers with
 * `contents`, from a document at `@frames/dash/index.page.json` so a relative
 * `file` resolves under `@frames/dash/`. Returns the settled snapshot, the
 * captured table, and the workspace paths read.
 */
export async function renderTableFactoryFile(
  expression: Expression,
  contents: string,
): Promise<{ snapshot: Snapshot; table: Table | undefined; reads: string[] }> {
  const document = documentFromDefinition(
    pageDocumentKind,
    {
      title: 'Test',
      page: {
        '@block/context': {
          extend: { result: expression },
          block: { '@block/text': { text: 'file' } },
        },
      },
    },
    { path: '@frames/dash/index.page.json' },
  );
  const runtime = createMockFrameRuntime({ document });
  const { frameResolver, reads } = recordingFrameResolver(runtime, { string: contents });
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture) },
    undefined,
    undefined,
    runtime,
    frameResolver,
  );
  const page = document.definition.page;
  if (!('@block/context' in page) || !page['@block/context']?.extend) {
    throw new Error('Expected the page context to extend a result.');
  }
  const snapshot = await renderAndSettle(engine, {
    '@block/context': {
      extend: { result: page['@block/context'].extend.result },
      block: { '@block/probe': {} },
    },
  });
  engine.dispose();
  return { snapshot, table: capture.table, reads };
}

/** Every message down an error's `cause` chain, outermost first. */
export function errorMessages(error: Error | undefined): string[] {
  const messages: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages;
}
