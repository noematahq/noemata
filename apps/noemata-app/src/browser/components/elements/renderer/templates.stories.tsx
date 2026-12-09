import { useEffect, useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '@noemata/frames/shared/blocks/nodes/testing/seed_root_frame_runtime.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import { pageDocumentKind } from '@noemata/frames/shared/document/page_document_kind.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { blockRegistry, expressionRegistry, componentRegistry } from '../frame_registries.ts';
import { RuntimeRenderer } from './runtime_renderer.tsx';

function useTemplatesEngine(templates: TemplatesDefinition, block: AbstractBlock) {
  const engine = useMemo(() => {
    const definition: PageDefinition = {
      title: 'Templates',
      page: { '@block/fragment': null },
      templates,
    };
    const document = documentFromDefinition(pageDocumentKind, definition, {
      path: '@frames/templates_story.page.json',
    });

    const runtime = createMockFrameRuntime({ document });
    return createSeededEngine(runtime, {
      reducer: blockRegistry,
      compiler: expressionRegistry,
    });
  }, [templates]);

  useEffect(() => {
    engine.render(block);
  }, [engine, block]);

  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  return engine;
}

function TemplatesStory({
  templates,
  block,
}: {
  templates: TemplatesDefinition;
  block: AbstractBlock;
}) {
  const engine = useTemplatesEngine(templates, block);
  return <RuntimeRenderer engine={engine} registry={componentRegistry} />;
}

const meta = preview.meta({
  title: '@renderer/templates',
  component: TemplatesStory,
  parameters: { layout: 'centered' },
});

export const BlockReference = meta.story({
  name: 'Block reference template',
  render: () => (
    <TemplatesStory
      templates={{
        blocks: {
          hero: {
            reference: {
              '@block/text': { text: 'Hello from a reference template!', size: 'xl' },
            },
          },
        },
      }}
      block={{ '@block/use': '#/block/hero' }}
    />
  ),
});

export const BlockPartial = meta.story({
  name: 'Block partial template with params',
  render: () => (
    <TemplatesStory
      templates={{
        blocks: {
          greet: {
            partial: {
              parameters: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
              template: {
                '@block/text': {
                  text: { '@expr/handlebars': 'Hello, {{name}}!' },
                  size: 'lg',
                },
              },
            },
          },
        },
      }}
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            { '@block/use': { ref: '#/block/greet', params: { name: 'Alice' } } },
            { '@block/use': { ref: '#/block/greet', params: { name: 'Bob' } } },
            { '@block/use': { ref: '#/block/greet', params: { name: 'world' } } },
          ],
        },
      }}
    />
  ),
});

export const ExpressionReference = meta.story({
  name: 'Expression reference template',
  render: () => (
    <TemplatesStory
      templates={{
        expressions: {
          pi: {
            reference: { '@expr/literal': 3.14159 },
          },
        },
      }}
      block={{
        '@block/context': {
          extend: {
            value: { '@expr/use': '#/expr/pi' },
          },
          block: {
            '@block/text': {
              text: { '@expr/handlebars': 'pi ≈ {{value}}' },
              size: 'lg',
            },
          },
        },
      }}
    />
  ),
});

export const ExpressionPartial = meta.story({
  name: 'Expression partial template with params',
  render: () => (
    <TemplatesStory
      templates={{
        expressions: {
          shout: {
            partial: {
              parameters: {
                type: 'object',
                properties: { phrase: { type: 'string' } },
              },
              template: { '@expr/handlebars': '{{phrase}}!!!' },
            },
          },
        },
      }}
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            {
              '@block/context': {
                extend: {
                  shouted: {
                    '@expr/use': { ref: '#/expr/shout', params: { phrase: 'Hello' } },
                  },
                },
                block: {
                  '@block/text': { text: { '@expr/handlebars': '{{shouted}}' } },
                },
              },
            },
            {
              '@block/context': {
                extend: {
                  shouted: {
                    '@expr/use': { ref: '#/expr/shout', params: { phrase: 'Goodbye' } },
                  },
                },
                block: {
                  '@block/text': { text: { '@expr/handlebars': '{{shouted}}' } },
                },
              },
            },
          ],
        },
      }}
    />
  ),
});
