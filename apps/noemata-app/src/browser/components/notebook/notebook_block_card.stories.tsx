import { Box, Text } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import * as Y from 'yjs';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { createClickHouseAutocompletionProvider } from '@noemata/clickhouse/shared/sql_completion/complete.ts';
import type { Suggestion } from '@noemata/db/sql_completion/completion_types.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import {
  embedAndComplete,
  type QueryTextCompletionProvider,
} from '@noemata/frames/shared/db/query_text_completion.ts';
import type { FrameEntry } from '@noemata/frames/shared/store/frame_store_types.ts';
import type { EditorCompletionSource } from '../../editor/completion.ts';
import { WorkspaceContext } from '../../workspace/workspace_context.ts';
import type { WorkspaceContextValue } from '../../workspace/workspace_types.ts';
import { CellFramePicker } from './cell_frame_picker.tsx';
import { CellTimerangePicker } from './cell_timerange_picker.tsx';
import { NotebookBlockCard } from './notebook_block_card.tsx';
import { createBlockCompletionSource } from './block_completion_source.ts';

/** A canned frame catalog so the frame picker works without a live workspace. */
const CANNED_FRAMES = [
  { id: '@opentelemetry/services', title: 'Services', params: {} },
  { id: '@opentelemetry/logs', title: 'Logs', params: {} },
  { id: '@opentelemetry/traces', title: 'Traces', params: {} },
  { id: 'services/checkout', title: 'Checkout', params: {} },
] as unknown as FrameEntry[];

const fakeWorkspace = {
  frameCatalog: {
    find: async (query: string) => {
      const needle = query.trim().toLowerCase();
      return needle
        ? CANNED_FRAMES.filter(
            (f) => f.id.toLowerCase().includes(needle) || f.title.toLowerCase().includes(needle),
          )
        : CANNED_FRAMES;
    },
  },
} as unknown as WorkspaceContextValue;

const meta = preview.meta({
  title: 'Notebook/Block cell',
  component: NotebookBlockCard,
  parameters: { layout: 'padded' },
});

/** Per-table canned schemas, so the story shows scope changing with the cell's `from`. */
const CANNED_SCHEMA: Record<string, ReadonlyArray<{ name: string; type: string }>> = {
  spans: [
    { name: 'ServiceName', type: 'LowCardinality(String)' },
    { name: 'SpanName', type: 'String' },
    { name: 'Duration', type: 'UInt64' },
    { name: 'Timestamp', type: 'DateTime64(9)' },
    { name: 'StatusCode', type: 'LowCardinality(String)' },
  ],
  logs: [
    { name: 'Body', type: 'String' },
    { name: 'SeverityText', type: 'LowCardinality(String)' },
    { name: 'ServiceName', type: 'LowCardinality(String)' },
    { name: 'Timestamp', type: 'DateTime64(9)' },
  ],
};
const CANNED_AGGREGATES = ['count', 'avg', 'sum', 'max', 'min'];
const CANNED_FUNCTIONS = ['toUnixTimestamp', 'toStartOfMinute'];
const CANNED_TABLES = ['spans', 'logs', 'metrics'];
const CANNED_VALUES: Record<string, string[]> = {
  ServiceName: ['frontend', 'checkout', 'cart'],
  StatusCode: ['OK', 'ERROR'],
};

/**
 * A self-contained {@link DBViewMetadata} for stories: the real ClickHouse
 * structural classifier (so embeddings are classified for real) paired with
 * canned completion data keyed by the in-scope table (no database). Only
 * `complete` is exercised by the completion pipeline; the rest satisfy the
 * interface.
 */
function createFakeAutocomplete(): DBViewMetadata {
  const provider = createClickHouseAutocompletionProvider();
  const structural: QueryTextCompletionProvider = {
    classify: (sql, position) => provider.classify(sql, position),
    async complete(context) {
      const want = new Set(context.suggest);
      const items: Suggestion[] = [];
      const scopeTable = context.scope.tables[0]?.name;
      const columns = (scopeTable && CANNED_SCHEMA[scopeTable]) || [];
      if (want.has('column')) {
        for (const c of columns) {
          items.push({ label: c.name, insertText: c.name, kind: 'column', detail: c.type });
        }
      }
      if (want.has('aggregate')) {
        for (const f of CANNED_AGGREGATES) {
          items.push({
            label: f,
            insertText: `${f}()`,
            kind: 'aggregate',
            cursorOffset: f.length + 1,
          });
        }
      }
      if (want.has('function')) {
        for (const f of CANNED_FUNCTIONS) {
          items.push({
            label: f,
            insertText: `${f}()`,
            kind: 'function',
            cursorOffset: f.length + 1,
          });
        }
      }
      if (want.has('table')) {
        for (const t of CANNED_TABLES) {
          items.push({ label: t, insertText: t, kind: 'table' });
        }
      }
      if (want.has('value') && context.scope.comparisonField) {
        for (const v of CANNED_VALUES[context.scope.comparisonField] ?? []) {
          items.push({ label: `'${v}'`, insertText: `'${v}'`, kind: 'value' });
        }
      }
      const prefix = context.prefix.toLowerCase();
      const suggestions =
        prefix.length === 0
          ? items
          : items.filter((item) => item.label.toLowerCase().startsWith(prefix));
      return { suggestions, range: context.range };
    },
  };
  return {
    complete: (request) => embedAndComplete(structural, request),
    columns: async (opts) => [...(CANNED_SCHEMA[opts.tables?.[0] ?? 'spans'] ?? [])],
    values: (async () => []) as DBViewMetadata['values'],
    columnNames: async () => new Set(),
    checkSeries: async () => [],
    check: async () => {},
  };
}

const WATERFALL_SOURCE = `{
  "@block/waterfall": {
    "from": "spans",
    "x1": "",
    "x2": "max(Timestamp)",
    "y": "SpanName",
    "title": "SpanName"
  }
}`;

const NESTED_QUERY_SOURCE = `{
  "@block/stat": {
    "title": "Errors",
    "value": {
      "@expr/query": {
        "from": "logs",
        "select": [{ "Errors": "" }],
        "where": ""
      }
    }
  }
}`;

const STAT_SOURCE = `{
  "@block/stat": {
    "title": "Log records",
    "value": {
      "@expr/query": {
        "from": "logs",
        "select": [{ "LogCount": "count()" }],
        "timerange": { "from": { "value": -1, "unit": "hours" } }
      }
    }
  }
}`;

/** A stand-in for a block's live engine output, so the cell renders without an engine. */
function StatResult() {
  return (
    <Text fontSize="4xl" fontWeight="bold" lineHeight="shorter">
      17.89K
    </Text>
  );
}

/** Owns a stable Yjs doc per mount so the embedded editor doesn't remount on re-render. */
function CardStory({
  readOnly,
  open,
  source = STAT_SOURCE,
  title,
  frame,
  from,
  to,
  stale,
  editable,
  completionSource,
  children,
}: {
  readOnly?: boolean;
  /** Force the cell open (cells are collapsed by default, opening on create/click). */
  open?: boolean;
  source?: string;
  title?: string;
  frame?: string;
  from?: string;
  to?: string;
  /** Show the unrun-edits state: accented run button + dimmed output. */
  stale?: boolean;
  /** Wire the editable header (inline title, interactive picker chips, run button). */
  editable?: boolean;
  completionSource?: EditorCompletionSource;
  children?: React.ReactNode;
}) {
  const [doc] = useState(() => {
    const created = new Y.Doc();
    created.getText('root').insert(0, source);
    return created;
  });
  // Local header state so the editable stories are interactive (the real wiring
  // lives in `block_node_view` / the Phase 3 pickers).
  const [titleState, setTitleState] = useState(title ?? '');
  const [frameState, setFrameState] = useState(frame);
  const [windowState, setWindowState] = useState(from && to ? { from, to } : undefined);

  // The real Phase 3 pickers, wired to local state. `CellFramePicker` reads the
  // (faked) workspace catalog from context. The window control renders in both
  // modes — read-only it is the same chip without affordances — so it is built
  // once and only its mode differs.
  const timeControl = (
    <CellTimerangePicker
      frame={frameState}
      from={windowState?.from}
      to={windowState?.to}
      readOnly={!editable}
      onChange={(range) => setWindowState(range ?? undefined)}
    />
  );
  const interactiveControls = editable
    ? {
        onRun: () => {},
        onChangeTitle: setTitleState,
        frameControl: (
          <CellFramePicker frame={frameState} onChange={(f) => setFrameState(f ?? undefined)} />
        ),
        timeControl,
      }
    : { timeControl };

  return (
    <WorkspaceContext.Provider value={fakeWorkspace}>
      <Box maxWidth="2xl">
        <NotebookBlockCard
          doc={doc}
          title={editable ? titleState : title}
          frame={frame}
          readOnly={readOnly}
          stale={stale}
          focusGeneration={open ? 1 : undefined}
          completionSource={completionSource}
          {...interactiveControls}
        >
          {children ?? <StatResult />}
        </NotebookBlockCard>
      </Box>
    </WorkspaceContext.Provider>
  );
}

export const Collapsed = meta.story({
  name: 'Collapsed (default)',
  render: () => <CardStory readOnly />,
});

export const Expanded = meta.story({
  name: 'Expanded (on create / header click)',
  render: () => <CardStory open />,
});

export const TitledAndBound = meta.story({
  name: 'Titled · bound to a frame + window',
  render: () => (
    <CardStory
      readOnly
      title="Checkout p95 latency"
      frame="services/checkout"
      from="2026-06-22T14:00:00.000Z"
      to="2026-06-22T15:00:00.000Z"
    />
  ),
});

export const Untitled = meta.story({
  name: 'Untitled · subdued title fallback',
  render: () => <CardStory readOnly />,
});

export const EditableHeader = meta.story({
  name: 'Editable header (title + pickers + run)',
  render: () => (
    <CardStory
      editable
      open
      title="Checkout p95 latency"
      frame="services/checkout"
      from="2026-06-22T14:00:00.000Z"
      to="2026-06-22T15:00:00.000Z"
    />
  ),
});

export const StaleEdits = meta.story({
  name: 'Stale (unrun edits) · accented run + dimmed output',
  render: () => (
    <CardStory
      editable
      open
      stale
      title="Checkout p95 latency"
      frame="services/checkout"
      from="2026-06-22T14:00:00.000Z"
      to="2026-06-22T15:00:00.000Z"
    />
  ),
});

export const OneLine = meta.story({
  name: 'Fresh cell · one editor line',
  render: () => <CardStory editable open source="{}" />,
});

export const WithSqlCompletions = meta.story({
  name: 'Expanded · SQL autocompletion',
  render() {
    function Story() {
      const completionSource = useMemo(
        () =>
          createBlockCompletionSource(createFakeAutocomplete(), { contextKeys: ['recent_spans'] }),
        [],
      );
      return (
        <CardStory source={WATERFALL_SOURCE} completionSource={completionSource}>
          <Text fontSize="sm" color="fg.muted">
            Type in <code>x1</code> (scalar → columns + aggregates) or <code>from</code> (→ tables +
            context keys). Use ⌃Space to trigger.
          </Text>
        </CardStory>
      );
    }
    return <Story />;
  },
});

export const NestedQueryCompletions = meta.story({
  name: 'Expanded · @expr/query scope (per-cell from)',
  render() {
    function Story() {
      const completionSource = useMemo(
        () => createBlockCompletionSource(createFakeAutocomplete()),
        [],
      );
      return (
        <CardStory source={NESTED_QUERY_SOURCE} completionSource={completionSource}>
          <Text fontSize="sm" color="fg.muted">
            The query&apos;s <code>from</code> is <code>logs</code>, so completing the empty
            <code>select</code> or <code>where</code> offers logs columns (Body, SeverityText…), not
            spans columns.
          </Text>
        </CardStory>
      );
    }
    return <Story />;
  },
});

export const LongSource = meta.story({
  name: 'Expanded · longer source',
  render: () => (
    <CardStory
      source={`{
  "@block/plot": {
    "y": { "label": "Records" },
    "color": { "legend": "swatches" },
    "from": {
      "@expr/timeseries_query": {
        "from": "logs",
        "select": [{ "LogCount": "count()" }, "ServiceName"],
        "where": "ServiceName IN ('frontend-web', 'frontend-proxy', 'kafka')",
        "group_by": "ServiceName",
        "timerange": { "from": { "value": -1, "unit": "hours" } },
        "resolution": "low"
      }
    },
    "marks": [{ "line": { "y": "LogCount", "stroke": "ServiceName" } }]
  }
}`}
    />
  ),
});
