import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewTimeseriesScalar } from '@noemata/frames-schema/view/view_definition.ts';
import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import type { FrameDocumentResolver } from '../../../document/frame_document_resolver.ts';
import { documentFromDefinition } from '../../../testing/document_from_definition.ts';

/**
 * Pages are authored as {@link AbstractBlock} (the loose runtime shape) because
 * tests embed the test-only `@block/probe` and other dynamically-typed blocks.
 */
type PageBlock = AbstractBlock;

/** A no-op page for frames whose tests drive an ad-hoc block via the harness. */
const EMPTY_PAGE: PageBlock = { '@block/fragment': null };

/**
 * A frame's view and the page rendered over it. A frame carries no page of its
 * own, so a fixture hands the harness both and the harness renders the page
 * against the view — the same split the route hosts make.
 */
export interface FrameFixture {
  definition: FrameDefinition;
  page: PageBlock;
}

/** Pair a suite-local view definition with the page a harness renders over it. */
export function fixtureOf(definition: FrameDefinition, page: PageBlock = EMPTY_PAGE): FrameFixture {
  return { definition, page };
}

/**
 * A frame whose view is the traces table (timestamped on `Timestamp`), with an
 * arbitrary `page`. This is the workhorse fixture: tests supply the page (a
 * real display/interaction block, or a probe) and the view backs its queries.
 */
export function tracesViewFrame(traces: string, page: PageBlock = EMPTY_PAGE): FrameFixture {
  return {
    page,
    definition: {
      view: { tables: { [traces]: { table: { timestamp: 'Timestamp' } } } },
    },
  };
}

/**
 * Traces view exposing a view-level scalar binding (`DurationValue`, aliasing
 * the physical `Duration` column). A query may reference the binding name and
 * the compiler substitutes the expression — exercising the "semantic layer"
 * promise without assuming a storage unit.
 */
export function tracesScalarFrame(traces: string, page: PageBlock = EMPTY_PAGE): FrameFixture {
  return {
    page,
    definition: {
      view: {
        tables: {
          [traces]: { table: { timestamp: 'Timestamp', with: { DurationValue: 'Duration' } } },
        },
      },
    },
  };
}

/** A single-table view over `table`, timestamped on `timestamp` (e.g. `TimeUnix` for metrics). */
export function singleTableFrame(
  table: string,
  timestamp: string,
  page: PageBlock = EMPTY_PAGE,
): FrameFixture {
  return {
    page,
    definition: {
      view: { tables: { [table]: { table: { timestamp } } } },
    },
  };
}

/**
 * A `timeseries` view over an OTLP metric table, keyed the way the shipped
 * packs key one — the emitter's resource plus the metric and its attributes —
 * with `measures` declared on it.
 *
 * This is the fixture for anything reading a measure: {@link singleTableFrame}
 * builds a plain `table`, which by design cannot express one.
 */
export function timeseriesFrame(
  table: string,
  measures: Record<string, ViewTimeseriesScalar>,
  page: PageBlock = EMPTY_PAGE,
): FrameFixture {
  return {
    page,
    definition: {
      view: {
        tables: {
          [table]: {
            timeseries: {
              timestamp: 'TimeUnix',
              identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
              accumulation_start: 'StartTimeUnix',
              with: measures,
            },
          },
        },
      },
    },
  };
}

/** A multi-table view — each entry becomes its own CTE with its own timestamp. */
export function multiTableFrame(
  tables: { table: string; timestamp: string }[],
  page: PageBlock = EMPTY_PAGE,
): FrameFixture {
  return {
    page,
    definition: {
      view: {
        tables: Object.fromEntries(
          tables.map((t) => [t.table, { table: { timestamp: t.timestamp } }]),
        ),
      },
    },
  };
}

/**
 * A three-level derivation over one physical table: `spans` (all rows, the only
 * alias naming the physical table), `server_spans` refining it by kind, and
 * `server_errors` refining that by status. Each level adds a scalar and keeps
 * the ones above it, so a query against `server_errors` reads the scalars of
 * all three levels.
 */
export function derivedTablesFrame(
  traces: string,
  serverKind: string,
  errorStatus: string,
  page: PageBlock = EMPTY_PAGE,
): FrameFixture {
  return {
    page,
    definition: {
      view: {
        tables: {
          spans: {
            table: {
              from: traces,
              timestamp: 'Timestamp',
              with: { Level: "'all'", Rows: 'count()' },
            },
          },
          server_spans: {
            table: {
              from: 'spans',
              where: `SpanKind = '${serverKind}'`,
              with: { ServerRows: 'count()' },
            },
          },
          server_errors: {
            table: {
              from: 'server_spans',
              where: `StatusCode = '${errorStatus}'`,
              with: { ErrorLevel: "'errors'" },
            },
          },
        },
      },
    },
  };
}

/** Logical name used to register/resolve the derived-tables child frame. */
const DERIVED_CHILD_FRAME_NAME = '@frames/derived-child.frame.json';

/**
 * A frame importing only `tables` of {@link derivedTablesFrame} — the shape that
 * exercises an import filter selecting a derived alias whose parents it leaves
 * unexposed.
 */
export function derivedImporterFrame(tables: string[], page: PageBlock = EMPTY_PAGE): FrameFixture {
  return {
    page,
    definition: {
      view: { imports: { [DERIVED_CHILD_FRAME_NAME]: { tables } }, tables: {} },
    },
  };
}

/**
 * A resolver serving {@link derivedTablesFrame} as an importable child, so a
 * parent can splice a *subset* of its aliases and exercise the rule that a
 * derivation resolves before the import's `tables` filter selects from it.
 */
export function derivedFrameResolver(
  traces: string,
  serverKind: string,
  errorStatus: string,
): FrameDocumentResolver {
  const child = documentFromDefinition(
    frameDocumentKind,
    derivedTablesFrame(traces, serverKind, errorStatus).definition,
    { path: DERIVED_CHILD_FRAME_NAME },
  );
  return (name: string) => {
    if (name === DERIVED_CHILD_FRAME_NAME) {
      return Promise.resolve(child);
    }
    return Promise.reject(new Error(`Unexpected frame reference "${name}"`));
  };
}
