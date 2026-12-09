import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { ElementStory } from '../testing/element_story.tsx';
import {
  DISABLED_COLUMN,
  DISABLED_ROLLUP,
  ENABLED_COLUMN,
  ENABLED_PROJECTION,
  ENABLED_ROLLUP,
  PENDING_ROLLUP,
  resourceBlock,
  resourceContextDocuments,
} from './resource_detail_fixtures.ts';

/**
 * Renders the `@noemata/resources` detail template from an inline
 * `@expr/from_resources` row and installed sizes with the mock query runtime.
 */
const meta = preview.meta({
  title: 'Templates/Resource detail',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

function ResourceDetailStory({ row }: { row: ResourceCatalogRow }) {
  const frameRuntime = useMemo(
    () => createMockFrameRuntime({ contextDocuments: resourceContextDocuments() }),
    [],
  );
  const block = useMemo(() => resourceBlock('detail', [row]), [row]);
  return <ElementStory block={block} frameRuntime={frameRuntime} />;
}

/** Shows the stored size of an installed column. */
export const EnabledColumn = meta.story({
  render: () => <ResourceDetailStory row={ENABLED_COLUMN} />,
});

/** Shows a disabled column whose draft differs from the served revision. */
export const DisabledColumn = meta.story({
  render: () => <ResourceDetailStory row={DISABLED_COLUMN} />,
});

/** Shows a disabled rollup that the draft adds. */
export const DisabledRollup = meta.story({
  render: () => <ResourceDetailStory row={DISABLED_ROLLUP} />,
});

/** Shows the stored size and rows of an installed rollup. */
export const EnabledRollup = meta.story({
  render: () => <ResourceDetailStory row={ENABLED_ROLLUP} />,
});

/** Shows an enabled rollup that publication has not installed yet. */
export const PendingRollup = meta.story({
  render: () => <ResourceDetailStory row={PENDING_ROLLUP} />,
});

/** Shows a projection, whose storage the page does not measure. */
export const EnabledProjection = meta.story({
  render: () => <ResourceDetailStory row={ENABLED_PROJECTION} />,
});
