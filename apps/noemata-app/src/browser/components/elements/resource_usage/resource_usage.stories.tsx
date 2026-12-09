import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { ElementStory } from '../testing/element_story.tsx';
import {
  EXECUTIONS,
  usageBlock,
  usageContextDocuments,
  type UsageBlock,
} from './resource_usage_fixtures.ts';

/**
 * Renders the `@noemata/resources` usage templates with inline query
 * executions and the mock query runtime.
 */
const meta = preview.meta({
  title: 'Templates/Resource usage',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

function UsageStory({ block, plan, page }: { block: UsageBlock; plan?: string; page?: string }) {
  const frameRuntime = useMemo(
    () => createMockFrameRuntime({ contextDocuments: usageContextDocuments() }),
    [],
  );
  const rendered = useMemo(
    () =>
      usageBlock(
        block,
        EXECUTIONS.filter(
          (row) =>
            (plan === undefined || row.plan === plan) &&
            (page === undefined || row.frame_id === page),
        ),
      ),
    [block, plan, page],
  );
  return <ElementStory block={rendered} frameRuntime={frameRuntime} />;
}

/** Plans run by pages and workflows, sorted by bytes read. */
export const QueryList = meta.story({
  render: () => <UsageStory block="query_list" />,
});

/** A plan run by one page. */
export const QueryDetail = meta.story({
  render: () => <UsageStory block="query_detail" plan="logs/severity-timeline" />,
});

/** Pages grouped by route and sorted by bytes read. */
export const PageList = meta.story({
  render: () => <UsageStory block="page_list" />,
});

/** A page with two plans. */
export const PageDetail = meta.story({
  render: () => <UsageStory block="page_detail" page="@noemata/+/detections" />,
});
