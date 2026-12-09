import { HStack, Icon, Stack, Tabs, Text } from '@chakra-ui/react';
import { useEffect, useMemo, useState } from 'react';
import { LuBan, LuBug } from 'react-icons/lu';
import type {
  RunInspectable,
  RunQuery,
  RunSourceLocation,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { findInspectable } from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { GradientIcon } from '../../ui/gradient_icon.tsx';
import { IconButton } from '../../ui/icon_button.tsx';
import { PanelHeader } from '../side_panel/panel_header.tsx';
import { useDebugNavigation } from './debug_navigation.ts';
import { FilesTab } from './files_tab.tsx';
import { InspectableDetail } from './inspectable_detail.tsx';
import { InspectableList } from './inspectable_list.tsx';
import { PerformanceTab } from './performance_tab.tsx';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { SpanDetailDrawer } from './span_detail_drawer.tsx';
import { TabEmptyState } from './tab_empty_state.tsx';

const DEBUG_PANEL_TABS = [
  { key: 'inspect', title: 'Inspect' },
  { key: 'performance', title: 'Performance' },
  { key: 'files', title: 'Files' },
] as const;

export type DebugPanelTab = (typeof DEBUG_PANEL_TABS)[number]['key'];

export interface DebugPanelViewProps {
  /** The current frame's title, or `null` when no frame is displayed. */
  frameTitle: string | null;
  /** The frame's inspectables, as a tree in render order. */
  inspectables: RunInspectable[];
  /** Epoch milliseconds when the frame started loading, used to position query rows. */
  loadStart: number;
  /** Runs `resource/analyze` for the plan of the query that the drawer shows. */
  analyzer: QueryAnalyzer;
  /** Open the file panel at an inspectable's source location. */
  onOpenSource(location: Pick<RunSourceLocation, 'path' | 'line'>): void;
  /** Close the debug panel. */
  onClose(): void;
  /**
   * Drop everything captured so far. Absent on a surface with no capture of its
   * own to empty; the header then renders no Clear action.
   */
  onClear?(): void;
  /** Whether this is the last-focused panel — drives the header icon's gradient. */
  active?: boolean;
  /** The tab shown on mount (used by stories); defaults to `inspect`. */
  initialTab?: DebugPanelTab;
}

/**
 * Renders the Inspect, Performance, and Files tabs. Clear empties the span
 * capture. Navigation state stays local to the panel.
 */
export function DebugPanelView({
  frameTitle,
  inspectables,
  loadStart,
  analyzer,
  onOpenSource,
  onClose,
  onClear,
  active = false,
  initialTab = 'inspect',
}: DebugPanelViewProps) {
  const [tab, setTab] = useState<DebugPanelTab>(initialTab);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedQuery, setSelectedQuery] = useState<RunQuery | null>(null);
  const selected = useMemo(
    () => (selectedId != null ? findInspectable(inspectables, selectedId) : undefined),
    [inspectables, selectedId],
  );

  const { subscribe, read, clear } = useDebugNavigation();

  // Honour an external "reveal this inspectable" request (the inspect menu's
  // Debug action): switch to Inspect and drill into it. `apply` runs from the
  // store subscription (a request while the panel is open) and, deferred, once
  // on mount (a request made before the panel opened) — never synchronously in
  // the effect body, so it doesn't cascade renders. `subscribe`/`read`/`clear`
  // are stable, so this re-runs only when the inspectable set changes.
  useEffect(() => {
    const apply = (): void => {
      const target = read();
      if (target !== null && findInspectable(inspectables, target)) {
        setTab('inspect');
        setSelectedId(target);
        clear();
      }
    };
    const unsubscribe = subscribe(apply);
    queueMicrotask(apply);
    return unsubscribe;
  }, [inspectables, subscribe, read, clear]);

  return (
    <Stack height="100%" gap="none">
      <PanelHeader
        bordered={false}
        onClose={onClose}
        actions={
          onClear ? (
            // Clearing drops the spans the open detail views were built from,
            // so the panel returns to the ledger with no span selected.
            <IconButton
              size="xs"
              aria-label="Clear captured telemetry"
              title="Clear captured telemetry"
              onClick={() => {
                setSelectedId(null);
                setSelectedQuery(null);
                onClear();
              }}
            >
              <LuBan />
            </IconButton>
          ) : undefined
        }
        title={
          <HStack gap="sm" minW="0">
            <GradientIcon active={active}>
              <Icon size="sm" color="fg.muted">
                <LuBug />
              </Icon>
            </GradientIcon>
            <Text fontSize="sm" fontWeight="semibold" color="fg.muted" truncate>
              Debug
            </Text>
          </HStack>
        }
      />
      <Tabs.Root
        value={tab}
        onValueChange={(details) => {
          const next = DEBUG_PANEL_TABS.find(({ key }) => key === details.value);
          if (next) {
            setTab(next.key);
          }
        }}
        size="sm"
        variant="line"
        lazyMount
        unmountOnExit
        display="flex"
        flexDirection="column"
        flexGrow={1}
        minH={0}
      >
        <Tabs.List paddingX="lg" flexShrink={0} overflowX="auto">
          {DEBUG_PANEL_TABS.map(({ key, title }) => (
            <Tabs.Trigger key={key} value={key} flexShrink={0}>
              {title}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="inspect" flexGrow={1} minH={0} overflowY="auto" padding="none">
          {selected ? (
            <InspectableDetail
              inspectable={selected}
              loadStart={loadStart}
              onBack={() => setSelectedId(null)}
              onOpenSource={onOpenSource}
              onSelectQuery={setSelectedQuery}
            />
          ) : inspectables.length === 0 ? (
            <TabEmptyState>
              {frameTitle
                ? `No inspectables registered for “${frameTitle}” yet.`
                : 'Open a frame to inspect its blocks.'}
            </TabEmptyState>
          ) : (
            <InspectableList inspectables={inspectables} onSelect={setSelectedId} />
          )}
        </Tabs.Content>
        <Tabs.Content value="performance" flexGrow={1} minH={0} padding="none">
          <PerformanceTab inspectables={inspectables} onSelectQuery={setSelectedQuery} />
        </Tabs.Content>
        <Tabs.Content value="files" flexGrow={1} minH={0} overflowY="auto" padding="none">
          <FilesTab inspectables={inspectables} onOpenSource={onOpenSource} />
        </Tabs.Content>
      </Tabs.Root>

      <SpanDetailDrawer
        query={selectedQuery}
        analyzer={analyzer}
        onClose={() => setSelectedQuery(null)}
        onOpenSource={onOpenSource}
      />
    </Stack>
  );
}
