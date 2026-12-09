import { useCallback, useEffect, useMemo, useState, Suspense } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Splitter } from '@chakra-ui/react';
import * as Y from 'yjs';
import { ts } from '@noemata/tinyschema';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '@noemata/frames/shared/blocks/nodes/testing/seed_root_frame_runtime.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { pageContentSchema } from '@noemata/frames-schema/document/page_definition.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import { Editor } from '../../../editor/editor.tsx';
import { blockRegistry, expressionRegistry, componentRegistry } from '../frame_registries.ts';
import { RuntimeRenderer } from './runtime_renderer.tsx';

const DEFAULT_BLOCK: Block = {
  '@block/stack': {
    direction: 'column',
    items: [
      {
        '@block/text': {
          text: 'Welcome to the Block runtime playground!',
          size: 'xl',
          color: 'success',
        },
      },
      {
        '@block/text': {
          text: 'Edit the JSON payload on the right, and see the UI update instantly. The Engine reconciles state gracefully.',
          color: 'muted',
        },
      },
      {
        '@block/stack': {
          direction: 'row',
          gap: 'xl',
          items: [
            {
              '@block/stack': {
                direction: 'column',
                items: [
                  { '@block/text': { text: 'Column 1', size: 'lg' } },
                  { '@block/text': 'Item A' },
                  { '@block/text': 'Item B' },
                ],
              },
            },
            {
              '@block/stack': {
                direction: 'column',
                items: [
                  { '@block/text': { text: 'Column 2', size: 'lg' } },
                  { '@block/text': 'Item C' },
                  { '@block/text': 'Item D' },
                ],
              },
            },
          ],
        },
      },
    ],
  },
};

const STORAGE_KEY_PLAYGROUND_JSON = 'block-playground:json-text';

/**
 * JSON Schema for the editor: the playground edits a frame's `page`, so we
 * surface the same schema (any block, or a bare page input) for inline
 * validation and autocomplete.
 */
const PAGE_SCHEMA = ts.standalone(pageContentSchema, { draft: 'draft/2019-09' });

function BlockPlayground() {
  const [jsonText, setJsonText] = useState(
    () =>
      sessionStorage.getItem(STORAGE_KEY_PLAYGROUND_JSON) ?? JSON.stringify(DEFAULT_BLOCK, null, 2),
  );
  const [blockTree, setBlockTree] = useState<AbstractBlock>(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY_PLAYGROUND_JSON);
      if (raw) {
        return JSON.parse(raw);
      }
    } catch {
      // fallback
    }
    return DEFAULT_BLOCK;
  });

  const doc = useMemo(() => new Y.Doc(), []);

  useEffect(() => {
    const root = doc.getText('root');
    if (root.toString() !== jsonText) {
      doc.transact(() => {
        root.delete(0, root.length);
        root.insert(0, jsonText);
      });
    }
  }, [doc, jsonText]);

  const engine = useMemo(() => {
    const runtime = createMockFrameRuntime();
    return createSeededEngine(runtime, {
      reducer: blockRegistry,
      compiler: expressionRegistry,
    });
  }, []);

  useEffect(() => {
    engine.render({
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: {
                    value: 15,
                    unit: 'minutes',
                  },
                },
              },
            },
          },
        },
        block: blockTree,
      },
    });
  }, [engine, blockTree]);

  const applyJson = useCallback((value: string) => {
    setJsonText(value);
    sessionStorage.setItem(STORAGE_KEY_PLAYGROUND_JSON, value);
    try {
      const parsed = JSON.parse(value) as AbstractBlock;
      setBlockTree(parsed);
    } catch {
      // Keep previous valid state on parse failure
    }
  }, []);

  const handleEditorChange = useCallback(
    ({ value }: { value: string }) => {
      applyJson(value);
    },
    [applyJson],
  );

  useEffect(() => {
    const root = doc.getText('root');
    const observer = () => {
      const value = root.toString();
      if (value !== jsonText) {
        handleEditorChange({ value });
      }
    };
    root.observe(observer);
    return () => root.unobserve(observer);
  }, [doc, handleEditorChange, jsonText]);

  return (
    <Splitter.Root
      defaultSize={[50, 50]}
      panels={[
        { id: 'left', minSize: 20 },
        { id: 'right', minSize: 20 },
      ]}
      style={{ height: '100vh', width: '100vw', overflow: 'hidden' }}
    >
      {/* Left pane – rendered blocks */}
      <Splitter.Panel id="left" asChild>
        <div style={{ height: '100%', overflow: 'auto', padding: 16 }}>
          <Suspense fallback={<div style={{ padding: 16, color: '#888' }}>Loading Engine...</div>}>
            <RuntimeRenderer registry={componentRegistry} engine={engine} />
          </Suspense>
        </div>
      </Splitter.Panel>

      <Splitter.ResizeTrigger id="left:right" />

      {/* Right pane – JSON editor */}
      <Splitter.Panel id="right" asChild>
        <div
          style={{ height: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
        >
          <div
            style={{
              padding: '8px 12px',
              borderBottom: '1px solid rgba(0,0,0,0.12)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              fontSize: '14px',
              fontFamily: 'monospace',
            }}
          >
            <span>Block Input</span>
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <Editor language="json" schema={PAGE_SCHEMA} doc={doc} />
          </div>
        </div>
      </Splitter.Panel>
    </Splitter.Root>
  );
}

const meta = preview.meta({
  title: '@renderer/playground',
  component: BlockPlayground,
  parameters: {
    layout: 'fullscreen',
  },
});

export const Playground = meta.story({
  name: 'Playground',
  render: () => <BlockPlayground />,
});
