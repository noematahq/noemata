import { Box, Button } from '@chakra-ui/react';
import { useState } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { flattenInspectables } from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import {
  ANSWERING_ANALYSIS,
  INSPECTABLES,
  NOT_ANALYZED_ANALYSIS,
  REFUSED_ANALYSIS,
  storyAnalyzer,
} from './debug_panel_story_data.ts';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { SpanDetailDrawer } from './span_detail_drawer.tsx';

const meta = preview.meta({
  title: 'Debug/QueryDrawer',
  component: SpanDetailDrawer,
  parameters: { layout: 'fullscreen' },
});

const QUERIES = flattenInspectables(INSPECTABLES).flatMap((node) => node.queries);

/** Finds the story query with `id`. */
function storyQuery(id: string): RunQuery {
  return QUERIES.find((query) => query.id === id)!;
}

/** Story query with an error status. */
const ERRORED: RunQuery = {
  ...storyQuery('token_cost_by_model#0'),
  status: 'error',
};

/** The analyzer of the stories that do not show the Declarations section's states. */
const ANSWERING = storyAnalyzer(ANSWERING_ANALYSIS);

/** Shows a fixed query in the drawer and provides a button to reopen it. */
function DrawerStory({
  query,
  analyzer = ANSWERING,
}: {
  query: RunQuery;
  analyzer?: QueryAnalyzer;
}) {
  const [open, setOpen] = useState(true);
  return (
    <Box height="100vh" bg="bg" padding="xl">
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Open query detail
      </Button>
      <SpanDetailDrawer
        query={open ? query : null}
        analyzer={analyzer}
        onClose={() => setOpen(false)}
        onOpenSource={() => {}}
      />
    </Box>
  );
}

export const Succeeded = meta.story({
  render: () => <DrawerStory query={QUERIES[0]!} />,
});

export const Errored = meta.story({
  render: () => <DrawerStory query={ERRORED} />,
});

/** A query that read a rollup and a stored column, each linked to its declaration. */
export const ResourceReads = meta.story({
  render: () => <DrawerStory query={storyQuery('services_by_requests#0')} />,
});

/** A query whose level skipped two rollups, with the refusal of each. */
export const ResourceSkips = meta.story({
  render: () => <DrawerStory query={storyQuery('latency_p95#0')} />,
});

/** An enabled rollup answers the plan, and a disabled stored column would answer it if enabled. */
export const AnswerIfEnabled = meta.story({
  render: () => <DrawerStory query={storyQuery('services_by_requests#0')} />,
});

/** Two rollups do not answer the plan, for its bucket and its quantile. */
export const Refusal = meta.story({
  render: () => (
    <DrawerStory query={storyQuery('latency_p95#0')} analyzer={storyAnalyzer(REFUSED_ANALYSIS)} />
  ),
});

/** The analysis runs. */
export const AnalysisLoading = meta.story({
  render: () => (
    <DrawerStory query={storyQuery('services_by_requests#0')} analyzer={storyAnalyzer('loading')} />
  ),
});

/** A level of the plan has a refused demand, so the analysis did not analyze it. */
export const NotAnalyzed = meta.story({
  render: () => (
    <DrawerStory
      query={storyQuery('services_by_requests#0')}
      analyzer={storyAnalyzer(NOT_ANALYZED_ANALYSIS)}
    />
  ),
});

/** The analysis command failed. */
export const AnalysisFailed = meta.story({
  render: () => (
    <DrawerStory
      query={storyQuery('services_by_requests#0')}
      analyzer={storyAnalyzer(new Error('The deployment revision is no longer served.'))}
    />
  ),
});

/** The capture holds no demand record of the query's plan. */
export const NoDemandRecord = meta.story({
  render: () => <DrawerStory query={storyQuery('error_rate_by_service#0')} />,
});
