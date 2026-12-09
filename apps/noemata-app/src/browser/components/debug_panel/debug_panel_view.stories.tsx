import { Box } from '@chakra-ui/react';
import { useState } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { RunInspectable } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  ANSWERING_ANALYSIS,
  CLEARED_INSPECTABLES,
  INSPECTABLES,
  LOAD_START,
  storyAnalyzer,
} from './debug_panel_story_data.ts';
import type { DebugPanelTab } from './debug_panel_view.tsx';
import { DebugPanelView } from './debug_panel_view.tsx';

/** Answers every drawer query with an enabled rollup and a disabled stored column. */
const ANALYZER = storyAnalyzer(ANSWERING_ANALYSIS);

const meta = preview.meta({
  title: 'Debug/Panel',
  component: DebugPanelView,
  parameters: { layout: 'fullscreen' },
});

/**
 * The panel over fixed telemetry. Clear swaps in the activity-free tree, the
 * same thing the panel shows once the capture buffer is empty.
 */
function PanelStory({
  frameTitle,
  inspectables,
  initialTab,
}: {
  frameTitle: string | null;
  inspectables: RunInspectable[];
  initialTab?: DebugPanelTab;
}) {
  const [cleared, setCleared] = useState(false);
  return (
    <Box height="100vh" width="420px" bg="bg" borderRightWidth="1px" borderColor="border">
      <DebugPanelView
        frameTitle={frameTitle}
        inspectables={cleared ? CLEARED_INSPECTABLES : inspectables}
        loadStart={LOAD_START}
        analyzer={ANALYZER}
        onOpenSource={() => {}}
        onClose={() => {}}
        onClear={() => setCleared(true)}
        active
        initialTab={initialTab}
      />
    </Box>
  );
}

export const Empty = meta.story({
  render: () => <PanelStory frameTitle={null} inspectables={[]} />,
});

export const Populated = meta.story({
  render: () => <PanelStory frameTitle="Services" inspectables={INSPECTABLES} />,
});

export const Performance = meta.story({
  render: () => (
    <PanelStory frameTitle="Services" inspectables={INSPECTABLES} initialTab="performance" />
  ),
});

export const Files = meta.story({
  render: () => <PanelStory frameTitle="Services" inspectables={INSPECTABLES} initialTab="files" />,
});
