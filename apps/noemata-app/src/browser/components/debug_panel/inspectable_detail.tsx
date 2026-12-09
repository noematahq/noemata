import { Box, Button, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { LuArrowDown, LuArrowLeft, LuArrowUp, LuFileCode } from 'react-icons/lu';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import type {
  RunInspectable,
  RunQuery,
  RunSourceLocation,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  querySourceLabel,
  totalQueryDurationMs,
} from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { CodeRenderer } from '../elements/code/code_renderer.tsx';
import { SNIPPET_MAX_LINES, clipLines } from './debug_panel_utils.ts';
import { DetailSection } from './detail_section.tsx';
import { ErrorItem } from './error_item.tsx';
import { QueryItem } from './query_item.tsx';

interface QuerySort {
  key: 'query' | 'start' | 'duration';
  desc: boolean;
}

function SortButton({
  label,
  active,
  desc,
  onClick,
}: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick(): void;
}) {
  return (
    <HStack
      as="button"
      gap="2xs"
      layerStyle="interactive"
      paddingY="xs"
      color={active ? 'fg' : 'fg.subtle'}
      onClick={onClick}
    >
      <Text fontSize="xs" fontWeight="medium">
        {label}
      </Text>
      {active ? <Icon boxSize="3">{desc ? <LuArrowDown /> : <LuArrowUp />}</Icon> : null}
    </HStack>
  );
}

function sortQueries(queries: RunQuery[], sort: QuerySort): RunQuery[] {
  const labels = new Map(queries.map((query) => [query, querySourceLabel(query)]));
  const sorted = [...queries].sort((a, b) => {
    switch (sort.key) {
      case 'query':
        return (labels.get(a) ?? '').localeCompare(labels.get(b) ?? '');
      case 'start':
        return a.start - b.start;
      case 'duration':
        return a.end - a.start - (b.end - b.start);
    }
  });
  return sort.desc ? sorted.reverse() : sorted;
}

export interface InspectableDetailProps {
  inspectable: RunInspectable;
  /** Epoch ms when the frame started loading — query starts render relative to it. */
  loadStart: number;
  onBack(): void;
  onOpenSource(location: Pick<RunSourceLocation, 'path' | 'line'>): void;
  /** Open the span-detail drawer for a query. */
  onSelectQuery(query: RunQuery): void;
}

/**
 * The sub-view for one inspectable, in the flat editorial style: a back
 * button over an identity header (id, summary stats, and the source file
 * linking into the file panel), then the snippet, the sortable query table,
 * and errors expanding inline off a guide line.
 */
export function InspectableDetail({
  inspectable,
  loadStart,
  onBack,
  onOpenSource,
  onSelectQuery,
}: InspectableDetailProps) {
  const totalMs = totalQueryDurationMs(inspectable.queries);
  const queryCount = inspectable.queries.length;
  const errorCount = inspectable.errors.length;
  const erroredQueryIds = new Set(inspectable.errors.flatMap((error) => error.queryIds));

  const [sort, setSort] = useState<QuerySort>({ key: 'duration', desc: true });
  const sortedQueries = useMemo(
    () => sortQueries(inspectable.queries, sort),
    [inspectable.queries, sort],
  );
  const toggleSort = (key: QuerySort['key']) => {
    setSort((previous) =>
      previous.key === key ? { key, desc: !previous.desc } : { key, desc: key === 'duration' },
    );
  };
  const sortButton = (key: QuerySort['key'], label: string) => (
    <SortButton
      label={label}
      active={sort.key === key}
      desc={sort.desc}
      onClick={() => toggleSort(key)}
    />
  );

  const source = inspectable.source;

  return (
    <Stack padding="xl" gap="lg">
      <Stack gap="sm" minW="0">
        <Box>
          <Button size="xs" variant="outline" onClick={onBack}>
            <LuArrowLeft />
            Back to list
          </Button>
        </Box>
        <Stack gap="xs" minW="0">
          <Text fontFamily="mono" fontSize="md" fontWeight="semibold" truncate>
            {inspectable.id}
          </Text>
          <HStack gap="xs" textStyle="caption" color="fg.muted">
            <Text>
              {queryCount} {queryCount === 1 ? 'query' : 'queries'}
            </Text>
            {totalMs > 0 ? (
              <>
                <Text color="fg.subtle">·</Text>
                <Text>{formatDurationAuto(totalMs)}</Text>
              </>
            ) : null}
            {errorCount > 0 ? (
              <>
                <Text color="fg.subtle">·</Text>
                <Text color="fg.error">
                  {errorCount} {errorCount === 1 ? 'error' : 'errors'}
                </Text>
              </>
            ) : null}
          </HStack>
          {source ? (
            <HStack
              as="button"
              layerStyle="interactive"
              gap="xs"
              paddingY="xs"
              textAlign="start"
              onClick={() => onOpenSource({ path: source.path, line: source.line })}
            >
              <Icon size="xs" color="fg.subtle" flexShrink={0}>
                <LuFileCode />
              </Icon>
              <Text fontFamily="mono" fontSize="sm" color="fg.muted" truncate flexGrow={1}>
                {source.path}
                {source.line != null ? `:${source.line}` : ''}
              </Text>
            </HStack>
          ) : null}
        </Stack>
      </Stack>

      {source?.snippet ? (
        <CodeRenderer
          code={clipLines(source.snippet, SNIPPET_MAX_LINES)}
          language={source.language ?? 'json'}
        />
      ) : null}

      {queryCount === 0 ? (
        <Text fontSize="sm" color="fg.subtle">
          No queries ran.
        </Text>
      ) : (
        <Stack gap="xs">
          <HStack gap="sm">
            {sortButton('query', 'Query')}
            <Box flexGrow={1} />
            <HStack minW="12" justifyContent="flex-end">
              {sortButton('start', 'Start')}
            </HStack>
            <HStack minW="12" justifyContent="flex-end">
              {sortButton('duration', 'Duration')}
            </HStack>
          </HStack>
          {sortedQueries.map((query) => (
            <QueryItem
              key={query.id}
              query={query}
              loadStart={loadStart}
              errored={erroredQueryIds.has(query.id)}
              onSelect={onSelectQuery}
            />
          ))}
        </Stack>
      )}

      {errorCount > 0 ? (
        <DetailSection title="Errors" count={errorCount}>
          <Stack gap="xs">
            {inspectable.errors.map((error) => (
              <ErrorItem key={error.id} error={error} />
            ))}
          </Stack>
        </DetailSection>
      ) : null}
    </Stack>
  );
}
