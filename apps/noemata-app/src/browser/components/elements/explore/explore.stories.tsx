import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import {
  pageDefinitionSchema,
  type PageDefinition,
} from '@noemata/frames-schema/document/page_definition.ts';
import { pagesDocument } from '@noemata/frames-schema/schema_documents.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import metricsPage from '@noemata/integrations/core/+/explore/metrics/index.page.json' with { type: 'json' };
import { ElementStory } from '../testing/element_story.tsx';
import { createMetricsRuntime, MEASURES, type FixtureMeasure } from './explore_fixtures.ts';

/**
 * Renders the core pack's `+/explore/metrics` page with mock measures and
 * time-series data.
 */
const pageValidator = pagesDocument.toValidator({ root: pageDefinitionSchema });

/** Returns `value` as a page definition, or throws when the page schema rejects it. */
function checkedPage(value: unknown): PageDefinition {
  const result = pageValidator.validate(value);
  if (!result.valid) {
    throw new Error(`Invalid page: ${JSON.stringify(result.errors.slice(0, 3))}`);
  }
  return value as PageDefinition;
}

const METRICS_PAGE = normalizePageContent(checkedPage(metricsPage).page);

const meta = preview.meta({
  title: 'Pages/explore',
  component: ElementStory,
  parameters: { layout: 'fullscreen' },
});

function MetricsStory({ measures }: { measures: readonly FixtureMeasure[] }) {
  const runtime = useMemo(() => createMetricsRuntime(measures), [measures]);
  const block = useMemo<Block>(
    () => ({
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': {
                  from: { value: -6, unit: 'hours' },
                  label: 'Last 6 hours',
                  comparison: { value: -1, unit: 'days' },
                },
              },
            },
          },
        },
        block: METRICS_PAGE,
      },
    }),
    [],
  );
  return <ElementStory block={block} frameRuntime={runtime} />;
}

export const Metrics = meta.story({
  name: '+/explore/metrics',
  render: () => <MetricsStory measures={MEASURES} />,
});

export const NoMeasures = meta.story({
  name: '+/explore/metrics, no measures',
  render: () => <MetricsStory measures={[]} />,
});
