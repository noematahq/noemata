import { Badge, Heading, HStack, Stack, Tabs } from '@chakra-ui/react';
import { useMemo, useState, type ReactNode } from 'react';
import type {
  RunQuery,
  RunSourceLocation,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { FlyoutPanel, FlyoutShell } from '../elements/drawer/flyout_panel.tsx';
import { useEscapeToClose } from '../elements/drawer/use_escape_to_close.ts';
import { SIZE_TO_WIDTH } from '../elements/util/size.ts';
import { formatSqlForDisplay } from './debug_panel_utils.ts';
import { DrawerAccordion, DrawerSection } from './drawer_accordion.tsx';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { QueryAnalysisSection } from './query_analysis_section.tsx';
import { queryResources } from './query_resources.ts';
import { QueryResourcesSection } from './query_resources_section.tsx';
import { queryChips, queryStats } from './query_stats.ts';
import { StatTiles } from './stat_tiles.tsx';
import {
  DetailBlock,
  KeyValueGrid,
  SourceLink,
  SourceSnippet,
  SqlCode,
  TimingBreakdown,
} from './span_detail_sections.tsx';
import { toContextRows, toParameterRows, useSpanMetadata } from './span_metadata.ts';
import { UsageLink } from './usage_link.tsx';
import { queryUsageHref } from './usage_page_href.ts';

const DRAWER_TABS = [
  { key: 'overview', title: 'Overview' },
  { key: 'attributes', title: 'Attributes' },
] as const;

type DrawerTab = (typeof DRAWER_TABS)[number]['key'];

export interface SpanDetailDrawerProps {
  /** The query whose span to inspect, or `null` when the drawer is closed. */
  query: RunQuery | null;
  /** Runs `resource/analyze` for the selected query's plan while the Declarations section is open. */
  analyzer: QueryAnalyzer;
  onClose(): void;
  /** Open the owning block's source in the file panel. */
  onOpenSource(location: Pick<RunSourceLocation, 'path' | 'line'>): void;
}

/** The padded, scrolling body of one drawer tab. */
function TabBody({ value, children }: { value: DrawerTab; children: ReactNode }) {
  return (
    <Tabs.Content value={value} flexGrow={1} minH={0} overflowY="auto" padding="none">
      <Stack px="xl" py="lg" gap="lg" minW="0">
        {children}
      </Stack>
    </Tabs.Content>
  );
}

/**
 * Shows query details in a viewport-anchored flyout. The header identifies the
 * owning block, links to its source, and shows status, query figures, and a
 * link to the plan's query usage report. Overview contains
 * collapsible sections for timing, the statement against the view, the executed
 * statement when it differs, the resources the statement read, the rollups it
 * skipped, declarations that answer the query's plan, query context, and the
 * block's source snippet. The Declarations section runs `analyzer` while it
 * is open. Closing the drawer or selecting another query aborts its request.
 * Timing, the statement, resources, and declarations start open. Attributes
 * shows bound parameters and captured span attributes.
 * Escape closes the drawer. The selected tab and open sections persist while
 * the drawer remains open and the selected query changes.
 */
export function SpanDetailDrawer({
  query,
  analyzer,
  onClose,
  onOpenSource,
}: SpanDetailDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('overview');
  useEscapeToClose(query !== null, onClose);

  const metadata = useSpanMetadata(query?.id ?? '');

  // Show the executed statement only when it differs from the semantic one
  // after formatting; a query without a semantic layer shows its executed
  // statement alone.
  const { semantic, executed } = useMemo(() => {
    if (!query) {
      return { semantic: undefined, executed: undefined };
    }
    const semanticRaw = query.semanticSQL ?? query.sourceSQL;
    const semanticFormatted = semanticRaw ? formatSqlForDisplay(semanticRaw) : undefined;
    const executedFormatted = formatSqlForDisplay(query.executedSQL ?? query.compiledSQL);
    return {
      semantic: semanticFormatted,
      executed: executedFormatted !== semanticFormatted ? executedFormatted : undefined,
    };
  }, [query]);

  // The `full` statement policy captures values that remain placeholders in
  // the SQL above.
  const parameterRows = useMemo(
    () => (query?.parameters ? toParameterRows(query.parameters) : []),
    [query],
  );
  const contextRows = useMemo(() => (query?.context ? toContextRows(query.context) : []), [query]);
  const resources = useMemo(
    () => (query?.resources === undefined ? null : queryResources(query.resources)),
    [query],
  );

  if (!query) {
    return null;
  }

  const source = query.owner.source;
  const chips = queryChips(query);
  const width = SIZE_TO_WIDTH.xl;

  return (
    <FlyoutShell width={width} boundary={null}>
      <FlyoutPanel
        id="query-detail"
        width={width}
        title={
          <Heading as="h2" size="md" fontFamily="mono" truncate>
            {query.owner.id}
          </Heading>
        }
        description={
          source || chips.length > 0 ? (
            <HStack gap="sm" minW="0">
              {source ? <SourceLink source={source} onOpenSource={onOpenSource} /> : null}
              {chips.map((chip) => (
                <Badge
                  key={chip.label}
                  size="xs"
                  variant="subtle"
                  colorPalette={chip.colorPalette}
                  flexShrink={0}
                >
                  {chip.label}
                </Badge>
              ))}
            </HStack>
          ) : undefined
        }
        header={
          <Stack gap="md" minW="0">
            <StatTiles stats={queryStats(query)} />
            {query.planKey === undefined ? null : (
              <UsageLink href={queryUsageHref(query.planKey)}>Query usage</UsageLink>
            )}
          </Stack>
        }
        closeLabel="Close query detail"
        onClose={onClose}
      >
        <Tabs.Root
          value={tab}
          onValueChange={(details) => {
            const next = DRAWER_TABS.find(({ key }) => key === details.value);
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
          <Tabs.List paddingX="xl" flexShrink={0}>
            {DRAWER_TABS.map(({ key, title }) => (
              <Tabs.Trigger key={key} value={key}>
                {title}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <TabBody value="overview">
            <DrawerAccordion
              open={[
                'timing',
                semantic === undefined ? 'executed' : 'semantic',
                'resources',
                'declarations',
              ]}
            >
              <DrawerSection value="timing" title="Timing">
                <TimingBreakdown query={query} />
              </DrawerSection>
              {semantic === undefined ? null : (
                <DrawerSection value="semantic" title="Semantic SQL">
                  <SqlCode code={semantic} />
                </DrawerSection>
              )}
              {executed === undefined ? null : (
                <DrawerSection value="executed" title="Executed SQL">
                  <SqlCode code={executed} />
                </DrawerSection>
              )}
              {resources === null ? null : (
                <DrawerSection value="resources" title="Resources">
                  <QueryResourcesSection resources={resources} />
                </DrawerSection>
              )}
              {query.planKey === undefined ? null : (
                <DrawerSection value="declarations" title="Declarations">
                  <QueryAnalysisSection analyzer={analyzer} query={query} />
                </DrawerSection>
              )}
              {contextRows.length === 0 ? null : (
                <DrawerSection value="context" title="Context">
                  <KeyValueGrid rows={contextRows} />
                </DrawerSection>
              )}
              {source?.snippet === undefined ? null : (
                <DrawerSection value="source" title="Source">
                  <SourceSnippet snippet={source.snippet} language={source.language} />
                </DrawerSection>
              )}
            </DrawerAccordion>
          </TabBody>
          <TabBody value="attributes">
            {parameterRows.length > 0 ? (
              <DetailBlock label="Parameters">
                <KeyValueGrid rows={parameterRows} />
              </DetailBlock>
            ) : null}
            <DetailBlock label="Span attributes">
              <KeyValueGrid rows={metadata} empty="No span attributes captured." />
            </DetailBlock>
          </TabBody>
        </Tabs.Root>
      </FlyoutPanel>
    </FlyoutShell>
  );
}
