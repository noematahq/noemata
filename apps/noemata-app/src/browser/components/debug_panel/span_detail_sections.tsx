import { Box, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuFileCode } from 'react-icons/lu';
import type {
  RunQuery,
  RunSourceLocation,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { CodeRenderer } from '../elements/code/code_renderer.tsx';
import { resolveNodeCSSColor } from '../elements/util/resolve_color_token.ts';
import { CopyButton } from '../../ui/copy_button.tsx';
import type { Metadatum } from './span_metadata.ts';
import { SNIPPET_MAX_LINES, clipLines } from './debug_panel_utils.ts';
import { queryPhases } from './query_phases.ts';
import { formatMilliseconds } from './query_stats.ts';

/** Shows content under a label. */
export function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack gap="xs" minW="0">
      <Text textStyle="label" color="fg.muted">
        {label}
      </Text>
      {children}
    </Stack>
  );
}

/** The number of SQL lines shown before a statement scrolls. */
const SQL_MAX_LINES = 12;

/** Shows a formatted SQL statement with line numbers, wrapped lines, and a copy action. */
export function SqlCode({ code }: { code: string }) {
  return (
    <CodeRenderer
      code={code}
      language="sql"
      wrap
      lineNumbers
      maxLines={SQL_MAX_LINES}
      action={<CopyButton value={code} label="Copy" />}
    />
  );
}

/** Shows rows in a label/value grid, or `empty` when no rows are available. */
export function KeyValueGrid({ rows, empty }: { rows: Metadatum[]; empty?: string }) {
  if (rows.length === 0) {
    return empty ? (
      <Text fontSize="sm" color="fg.subtle">
        {empty}
      </Text>
    ) : null;
  }
  return (
    <Box
      display="grid"
      gridTemplateColumns="minmax(8rem, max-content) 1fr"
      columnGap="lg"
      rowGap="xs"
      alignItems="baseline"
    >
      {rows.map(({ key, value }) => (
        <Box key={key} display="contents">
          <Text fontFamily="mono" fontSize="xs" color="fg.muted" truncate title={key}>
            {key}
          </Text>
          <Text fontFamily="mono" fontSize="xs" overflowWrap="anywhere">
            {value}
          </Text>
        </Box>
      ))}
    </Box>
  );
}

/** Shows a query owner's source location and opens it in the file panel when a callback is set. */
export function SourceLink({
  source,
  onOpenSource,
}: {
  source: RunSourceLocation;
  onOpenSource?: (location: Pick<RunSourceLocation, 'path' | 'line'>) => void;
}) {
  return (
    <HStack
      as={onOpenSource ? 'button' : 'div'}
      layerStyle={onOpenSource ? 'interactive' : undefined}
      gap="xs"
      minW="0"
      textAlign="start"
      onClick={
        onOpenSource ? () => onOpenSource({ path: source.path, line: source.line }) : undefined
      }
    >
      <Icon size="xs" color="fg.subtle" flexShrink={0}>
        <LuFileCode />
      </Icon>
      <Text fontFamily="mono" fontSize="xs" color="fg.muted" truncate>
        {source.path}
        {source.line != null ? `:${source.line}` : ''}
      </Text>
    </HStack>
  );
}

/** Shows the clipped source snippet of a query's owner. */
export function SourceSnippet({
  snippet,
  language,
}: Pick<RunSourceLocation, 'snippet' | 'language'>) {
  return (
    <CodeRenderer
      code={clipLines(snippet ?? '', SNIPPET_MAX_LINES)}
      language={language ?? 'json'}
    />
  );
}

/**
 * Shows each query timing phase as a row with a bar proportional to the phase's
 * share of wall time, the phase duration in milliseconds, and the share.
 * Zero-duration phases keep their rows with an empty bar.
 */
export function TimingBreakdown({ query }: { query: RunQuery }) {
  const phases = queryPhases(query);
  const total = query.end - query.start;
  return (
    <Box
      display="grid"
      gridTemplateColumns="max-content 1fr max-content max-content"
      columnGap="md"
      rowGap="xs"
      alignItems="center"
    >
      {phases.map((phase) => {
        const share = total > 0 ? phase.duration / total : 0;
        return (
          <Box key={phase.label} display="contents">
            <Text fontSize="xs" color="fg.muted">
              {phase.label}
            </Text>
            <Box height="2" borderRadius="xs" bg="bg.muted" overflow="hidden">
              <Box
                height="100%"
                borderRadius="xs"
                bg={resolveNodeCSSColor(phase.color)}
                style={{ width: `${share * 100}%` }}
              />
            </Box>
            <Text fontSize="xs" fontVariantNumeric="tabular-nums" textAlign="end">
              {formatMilliseconds(phase.duration)}
            </Text>
            <Text
              fontSize="xs"
              color="fg.subtle"
              fontVariantNumeric="tabular-nums"
              textAlign="end"
              minW="3em"
            >
              {Math.round(share * 100)}%
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
