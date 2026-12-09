import { lazy, Suspense } from 'react';
import { Box, Splitter } from '@chakra-ui/react';
import { useSidePanelContext } from './use_side_panel_context.ts';
import { MIN_PANEL_SHARE, useSidePanelLayout } from './use_side_panel_layout.ts';

/**
 * The panels load lazily: they are the only static path from the eager entry
 * into the heavy editor stacks (Monaco via the file editor, ProseMirror/tiptap
 * + markdown-it + highlight.js via the agent/notebook panels, d3 via the debug
 * panel's waterfall), and a panel renders nothing until opened. Each render
 * site wraps in `Suspense fallback={null}` — the panel region is empty while
 * closed, so there is nothing meaningful to show for the load beat either.
 */
const AgentPanel = lazy(() =>
  import('../agent_panel/agent_panel.tsx').then((m) => ({ default: m.AgentPanel })),
);
const DebugPanel = lazy(() =>
  import('../debug_panel/debug_panel.tsx').then((m) => ({ default: m.DebugPanel })),
);
const EditorPanel = lazy(() =>
  import('../editor_panel/editor_panel.tsx').then((m) => ({ default: m.EditorPanel })),
);
const NotebookPanel = lazy(() =>
  import('../notebook_panel/notebook_panel.tsx').then((m) => ({ default: m.NotebookPanel })),
);

const NOTEBOOK_PANEL_ID = 'notebook';
const AGENT_PANEL_ID = 'agent';
const EDITOR_PANEL_ID = 'editor';
const DEBUG_PANEL_ID = 'debug';
const TOP_REGION_ID = 'top';
const BOTTOM_REGION_ID = 'bottom';
const INNER_MIN_SIZE = MIN_PANEL_SHARE * 100;

/**
 * Returns two-panel splitter sizes `[a%, b%]`. When both panels are open, the
 * sizes use `bShare` for panel b; when one is open, that panel fills the row.
 * The side region and both panel rows use this calculation.
 */
function splitSizes({
  aOpen,
  bOpen,
  bShare,
}: {
  aOpen: boolean;
  bOpen: boolean;
  bShare: number;
}): [number, number] {
  if (aOpen && bOpen) {
    return [(1 - bShare) * 100, bShare * 100];
  }
  return aOpen ? [100, 0] : [0, 100];
}

/**
 * Contents of the side panel. The region stacks two rows: the notebook + agent
 * on top and the editor + debug on the bottom, split by a draggable horizontal
 * divider on the bottom row's persisted share. Each row holds two panels side by
 * side (each opening independently) and fills the region when it is the only one
 * open. Both rows split on one shared column share, so their vertical dividers
 * move together.
 *
 * The structure is fixed while any panel is open — a closed row/panel collapses
 * to zero and renders nothing while the open ones keep their place in the tree —
 * so toggling a panel never remounts its siblings. Full-screen is region-wide
 * (`Chrome` gives the side region the full content width); it does not change
 * how the open panels split within it. Open/close state comes from
 * `SidePanelContext`.
 *
 * Renders nothing while every panel is closed. A splitter skips a `size` change
 * while its root measures zero. When the root resizes, the splitter rescales its
 * last applied sizes instead of reading `size` again. Unmounting the splitters
 * while the region is collapsed ensures they mount with the open panels' sizes.
 */
export function SidePanel() {
  const { agent, notebook, editor, debug, visible } = useSidePanelContext();
  const { bottomShare, setBottomShare } = useSidePanelLayout();

  if (!visible) {
    return null;
  }

  const topOpen = notebook.isOpen || agent.isOpen;
  const bottomOpen = editor.isOpen || debug.isOpen;
  const stacked = topOpen && bottomOpen;
  const size = splitSizes({ aOpen: topOpen, bOpen: bottomOpen, bShare: bottomShare });

  return (
    <Splitter.Root
      orientation="vertical"
      height="100%"
      panels={[
        { id: TOP_REGION_ID, minSize: stacked ? INNER_MIN_SIZE : 0 },
        { id: BOTTOM_REGION_ID, minSize: stacked ? INNER_MIN_SIZE : 0 },
      ]}
      size={size}
      onResize={(details) => {
        if (stacked) {
          setBottomShare(details.size[1] / 100);
        }
      }}
    >
      <Splitter.Panel id={TOP_REGION_ID}>
        <SidePanelTopRegion />
      </Splitter.Panel>
      <Splitter.ResizeTrigger
        id={`${TOP_REGION_ID}:${BOTTOM_REGION_ID}`}
        display={stacked ? undefined : 'none'}
      />
      <Splitter.Panel id={BOTTOM_REGION_ID}>
        <SidePanelBottomRegion />
      </Splitter.Panel>
    </Splitter.Root>
  );
}

/**
 * Renders the notebook and agent side by side. Either panel can open
 * independently; when both are open, a draggable divider sets the shared column
 * share used by the bottom row.
 */
function SidePanelTopRegion() {
  const { agent, notebook, setLastFocused } = useSidePanelContext();
  const { columnShare, setColumnShare } = useSidePanelLayout();
  const bothOpen = notebook.isOpen && agent.isOpen;
  const size = splitSizes({
    aOpen: notebook.isOpen,
    bOpen: agent.isOpen,
    bShare: 1 - columnShare,
  });

  return (
    <Splitter.Root
      height="100%"
      panels={[
        { id: NOTEBOOK_PANEL_ID, minSize: bothOpen ? INNER_MIN_SIZE : 0 },
        { id: AGENT_PANEL_ID, minSize: bothOpen ? INNER_MIN_SIZE : 0 },
      ]}
      size={size}
      onResize={(details) => {
        if (bothOpen) {
          setColumnShare(details.size[0] / 100);
        }
      }}
    >
      <Splitter.Panel id={NOTEBOOK_PANEL_ID}>
        <Box
          height="100%"
          width="100%"
          overflow="hidden"
          onFocus={() => setLastFocused('notebook')}
        >
          {notebook.isOpen ? (
            <Suspense fallback={null}>
              <NotebookPanel />
            </Suspense>
          ) : null}
        </Box>
      </Splitter.Panel>
      <Splitter.ResizeTrigger
        id={`${NOTEBOOK_PANEL_ID}:${AGENT_PANEL_ID}`}
        display={bothOpen ? undefined : 'none'}
      />
      <Splitter.Panel id={AGENT_PANEL_ID}>
        <Box height="100%" width="100%" overflow="hidden" onFocus={() => setLastFocused('agent')}>
          {agent.isOpen ? (
            <Suspense fallback={null}>
              <AgentPanel />
            </Suspense>
          ) : null}
        </Box>
      </Splitter.Panel>
    </Splitter.Root>
  );
}

/**
 * Renders the file editor and debug panels side by side. Either panel can open
 * independently; when both are open, they use the column share set by the top
 * row.
 */
function SidePanelBottomRegion() {
  const { editor, debug, setLastFocused } = useSidePanelContext();
  const { columnShare, setColumnShare } = useSidePanelLayout();
  const bothOpen = editor.isOpen && debug.isOpen;
  const size = splitSizes({
    aOpen: editor.isOpen,
    bOpen: debug.isOpen,
    bShare: 1 - columnShare,
  });

  return (
    <Splitter.Root
      height="100%"
      panels={[
        { id: EDITOR_PANEL_ID, minSize: bothOpen ? INNER_MIN_SIZE : 0 },
        { id: DEBUG_PANEL_ID, minSize: bothOpen ? INNER_MIN_SIZE : 0 },
      ]}
      size={size}
      onResize={(details) => {
        if (bothOpen) {
          setColumnShare(details.size[0] / 100);
        }
      }}
    >
      <Splitter.Panel id={EDITOR_PANEL_ID}>
        <Box height="100%" width="100%" overflow="hidden" onFocus={() => setLastFocused('editor')}>
          {editor.isOpen ? (
            <Suspense fallback={null}>
              <EditorPanel />
            </Suspense>
          ) : null}
        </Box>
      </Splitter.Panel>
      <Splitter.ResizeTrigger
        id={`${EDITOR_PANEL_ID}:${DEBUG_PANEL_ID}`}
        display={bothOpen ? undefined : 'none'}
      />
      <Splitter.Panel id={DEBUG_PANEL_ID}>
        <Box height="100%" width="100%" overflow="hidden" onFocus={() => setLastFocused('debug')}>
          {debug.isOpen ? (
            <Suspense fallback={null}>
              <DebugPanel />
            </Suspense>
          ) : null}
        </Box>
      </Splitter.Panel>
    </Splitter.Root>
  );
}
