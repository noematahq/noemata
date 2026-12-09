import { Badge, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import type { AnalyzedDeclaration, QueryAnalysis, SkippedDeclaration } from './query_analysis.ts';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { DeclarationLink } from './query_resources_section.tsx';
import { DetailBlock } from './span_detail_sections.tsx';
import { useQueryAnalysis } from './use_query_analysis.ts';

/** The text of each reason `resource/analyze` gives for a plan it did not analyze. */
const NOT_ANALYZED = {
  no_demand: 'The analysis found no demand record for this plan.',
  refused:
    'A level of this plan has a refused demand, such as a join or an expression the compiler cannot expand. The analysis covers the other levels.',
} as const;

function Caption({ children }: { children: string }) {
  return (
    <Text fontSize="xs" color="fg.muted">
      {children}
    </Text>
  );
}

function DeclarationName({ declaration }: { declaration: AnalyzedDeclaration }) {
  return declaration.href === null ? (
    <Text fontFamily="mono" fontSize="xs" truncate title={declaration.ref}>
      {declaration.name}
    </Text>
  ) : (
    <DeclarationLink href={declaration.href} declaration={declaration.ref} />
  );
}

function DeclarationRow({ declaration }: { declaration: AnalyzedDeclaration }) {
  return (
    <HStack gap="sm" minW="0">
      <Badge size="xs" variant="subtle" flexShrink={0}>
        {declaration.kind === 'rollup' ? 'rollup' : 'stored column'}
      </Badge>
      <DeclarationName declaration={declaration} />
    </HStack>
  );
}

function SkippedRow({ skipped }: { skipped: SkippedDeclaration }) {
  return (
    <Stack gap="xs" minW="0">
      <HStack gap="sm" minW="0">
        <DeclarationName declaration={skipped} />
        <Badge size="xs" variant="subtle" colorPalette="orange" flexShrink={0}>
          {skipped.code}
        </Badge>
      </HStack>
      <Caption>{skipped.meaning}</Caption>
    </Stack>
  );
}

function DeclarationList({
  label,
  declarations,
}: {
  label: string;
  declarations: AnalyzedDeclaration[];
}) {
  return declarations.length === 0 ? null : (
    <DetailBlock label={label}>
      <Stack gap="sm" minW="0">
        {declarations.map((declaration) => (
          <DeclarationRow key={declaration.ref} declaration={declaration} />
        ))}
      </Stack>
    </DetailBlock>
  );
}

/** Lists the declarations of an analysis, the skipped rollups, and the reasons a plan was not analyzed. */
export function QueryAnalysisResult({ analysis }: { analysis: QueryAnalysis }) {
  const empty =
    analysis.answers.length === 0 &&
    analysis.wouldAnswer.length === 0 &&
    analysis.skipped.length === 0 &&
    analysis.notAnalyzed.length === 0;
  if (empty) {
    return <Caption>No declared rollup or stored column answers this query.</Caption>;
  }
  return (
    <Stack gap="md" minW="0">
      <DeclarationList label="Answers this query" declarations={analysis.answers} />
      <DeclarationList label="Would answer if enabled" declarations={analysis.wouldAnswer} />
      {analysis.skipped.length === 0 ? null : (
        <DetailBlock label="Rollups that do not answer">
          <Stack gap="sm" minW="0">
            {analysis.skipped.map((skipped) => (
              <SkippedRow key={`${skipped.ref}:${skipped.code}`} skipped={skipped} />
            ))}
          </Stack>
        </DetailBlock>
      )}
      {analysis.notAnalyzed.map((reason) => (
        <Caption key={reason}>{NOT_ANALYZED[reason]}</Caption>
      ))}
    </Stack>
  );
}

/**
 * Runs `resource/analyze` for the plan of `query` while the section is open,
 * and lists the declared rollups and stored columns that answer the plan or
 * would answer it if enabled, and the rollups that do not answer it with the
 * meaning of each skip code. Each declaration links to its resource page,
 * where its Enabled switch is.
 */
export function QueryAnalysisSection({
  analyzer,
  query,
}: {
  analyzer: QueryAnalyzer;
  query: RunQuery;
}) {
  const state = useQueryAnalysis(analyzer, query);
  if ('missing' in state) {
    return (
      <Caption>
        {state.missing === 'plan'
          ? 'The query has no plan to analyze.'
          : "The capture holds no demand record for this plan. The engine records a plan's demand when it first plans the plan in an hour, for a plan with a level that reads one view table. Clear removes the recorded demand until the page is reloaded."}
      </Caption>
    );
  }
  if ('loading' in state) {
    return (
      <HStack gap="sm">
        <Spinner size="xs" color="fg.muted" />
        <Caption>Analyzing the declarations of the plan…</Caption>
      </HStack>
    );
  }
  if ('error' in state) {
    return (
      <Text fontSize="xs" color="fg.error" overflowWrap="anywhere">
        {state.error}
      </Text>
    );
  }
  return <QueryAnalysisResult analysis={state.analysis} />;
}
