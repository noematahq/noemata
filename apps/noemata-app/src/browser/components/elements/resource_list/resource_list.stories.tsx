import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { ElementStory } from '../testing/element_story.tsx';
import {
  resourceBlock,
  resourceContextDocuments,
} from '../resource_detail/resource_detail_fixtures.ts';
import { DECLARED_RESOURCES } from './resource_list_fixtures.ts';

/**
 * Renders the `@noemata/resources` list template with inline
 * `@expr/from_resources` rows, installed sizes, and the mock query runtime.
 */
const meta = preview.meta({
  title: 'Templates/Resource list',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

function ResourceListStory() {
  const frameRuntime = useMemo(
    () => createMockFrameRuntime({ contextDocuments: resourceContextDocuments() }),
    [],
  );
  const block = useMemo(() => resourceBlock('list', DECLARED_RESOURCES), []);
  return <ElementStory block={block} frameRuntime={frameRuntime} />;
}

/** Six declared resources: installed, disabled, and not yet installed columns and rollups, and a projection. */
export const DeclaredResources = meta.story({
  render: () => <ResourceListStory />,
});
