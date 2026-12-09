import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import { outlineRule, overlayRule } from '../../ui/rule.ts';
import { FileDiffView } from './file_diff_view.tsx';

const ERRORS = [
  'MEMORY_LIMIT_EXCEEDED',
  'TOO_MANY_PARTS',
  'TABLE_IS_READ_ONLY',
  'KEEPER_EXCEPTION',
];

/** A workflow definition whose watched error names, threshold, and queried table vary. */
function watchlist(errors: readonly string[], above: number, table: string) {
  return `${JSON.stringify(
    {
      definition: {
        title: 'Error watchlist',
        severity: 'warning',
        schedule: { every: '1m' },
        inputs: { window: '5m', service: 'clickhouse' },
        labels: { team: 'storage', tier: 'database' },
        execute: {
          threshold: {
            above,
            for: '5m',
            group_by: 'ErrorName',
            observed_route: '@opentelemetry/services/clickhouse',
            value: 'toFloat64(ErrorCount)',
            where: `ErrorName IN (${errors.map((name) => `'${name}'`).join(', ')})`,
          },
        },
        guide: 'Reads `system.error_log` and sums the occurrences of each listed error name.',
        notify: { connector: 'page', repeat_every: '1h', resolve: true },
        annotations: { runbook: 'runbooks/clickhouse-errors.md', dashboard: 'clickhouse/errors' },
      },
      view: {
        queries: {
          error_log: {
            sql: `SELECT name AS ErrorName, sum(value) AS ErrorCount FROM ${table} GROUP BY ErrorName`,
          },
        },
      },
    },
    null,
    2,
  )}\n`;
}

const BEFORE = watchlist(ERRORS, 0, 'system.error_log');
const AFTER = watchlist(
  [...ERRORS, 'CANNOT_ALLOCATE_MEMORY'],
  5,
  "clusterAllReplicas('default', system.error_log)",
);

/** Shows the diff in a framed column, as it appears in an open publish row. */
function Example({ before, after }: { before: string | null; after: string | null }) {
  return (
    <Box width="3xl" padding="lg" bg="bg">
      <Box {...overlayRule(outlineRule('border'))}>
        <FileDiffView path="error_watchlist.json" before={before} after={after} />
      </Box>
    </Box>
  );
}

const meta = preview.meta({
  title: 'Components/FileDiffView',
  component: FileDiffView,
});

export const Modified = meta.story({
  name: 'A modified file, with hidden unchanged lines',
  render: () => <Example before={BEFORE} after={AFTER} />,
});

export const Added = meta.story({
  name: 'An added file',
  render: () => <Example before={null} after={AFTER} />,
});

export const Scrolling = meta.story({
  name: 'A file taller than the view',
  render: () => <Example before={null} after={AFTER.repeat(3)} />,
});
