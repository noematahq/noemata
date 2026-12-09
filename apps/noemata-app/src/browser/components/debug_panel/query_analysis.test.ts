import { describe, expect, it } from 'vitest';
import type {
  ResourceAnalysisRow,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { queryAnalysis, SKIP_CODE_MEANINGS } from './query_analysis.ts';
import { resourcePageHref } from './usage_page_href.ts';

const FILE = '@frames/@opentelemetry/views/traces/acceleration.resources.json';
const COST = { executions: 1, read_rows: 10, read_bytes: 100, server_ms: 0 };
const NONE = { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 };

/** A reported declaration of {@link FILE} that answers `plans` and skips `skipped`. */
function row(
  key: string,
  fields: Pick<ResourceAnalysisRow, 'kind' | 'enabled'> & {
    plans?: string[];
    skipped?: string[];
  },
): ResourceAnalysisRow {
  const answered = (fields.plans ?? []).map((plan) => ({ plan, ...COST, consumers: [] }));
  return {
    ref: `${FILE}#${key}`,
    kind: fields.kind,
    enabled: fields.enabled,
    source: 'file',
    answered,
    answered_totals: answered.length === 0 ? NONE : COST,
    skipped: (fields.skipped ?? []).map((code) => ({ code, plans: 1 })),
  };
}

function result(
  declarations: ResourceAnalysisRow[],
  notAnalyzed: ResourceAnalyzeResult['not_analyzed'] = [],
): ResourceAnalyzeResult {
  return {
    declarations,
    consumers: [],
    not_analyzed: notAnalyzed,
    unbound_placeholder_plans: 0,
    levels_without_view_table: 0,
    totals: COST,
  };
}

/** The frame of every resources file under `@frames/@opentelemetry/views/traces/`, and none elsewhere. */
const frameOf = (path: string) =>
  path.startsWith('@frames/@opentelemetry/views/traces/') ? '@opentelemetry/views/traces' : null;

describe('queryAnalysis', () => {
  it('lists answering declarations by enabled state and the actionable rollup skips', () => {
    const analysis = queryAnalysis(
      result([
        row('requests', { kind: 'rollup', enabled: true, plans: ['p1'] }),
        row('route', { kind: 'column', enabled: false, plans: ['p1'] }),
        row('latency', { kind: 'rollup', enabled: false, skipped: ['grain', 'not_reachable'] }),
        row('errors', { kind: 'rollup', enabled: true, skipped: ['no_view_table', 'coarser'] }),
        row('pod', { kind: 'column', enabled: false, skipped: ['not_read'] }),
        row('other_plan', { kind: 'rollup', enabled: true, plans: ['p2'], skipped: ['measure'] }),
      ]),
      'p1',
      frameOf,
    );
    const declaration = (key: string, kind: ResourceAnalysisRow['kind']) => ({
      ref: `${FILE}#${key}`,
      name: key,
      kind,
      href: resourcePageHref('@opentelemetry/views/traces', `${FILE}#${key}`),
    });
    expect(analysis).toEqual({
      answers: [declaration('requests', 'rollup')],
      wouldAnswer: [declaration('route', 'column')],
      skipped: [
        { ...declaration('latency', 'rollup'), code: 'grain', meaning: SKIP_CODE_MEANINGS.grain },
        {
          ...declaration('other_plan', 'rollup'),
          code: 'measure',
          meaning: SKIP_CODE_MEANINGS.measure,
        },
      ],
      notAnalyzed: [],
    });
  });

  it('reports why the plan was not analyzed, and leaves out the link of a file without a frame', () => {
    const outside = '@frames/scratch/acceleration.resources.json#requests';
    expect(
      queryAnalysis(
        result(
          [{ ...row('requests', { kind: 'rollup', enabled: false, plans: ['p1'] }), ref: outside }],
          [{ reason: 'refused', plans: 1, ...COST }],
        ),
        'p1',
        frameOf,
      ),
    ).toEqual({
      answers: [],
      wouldAnswer: [{ ref: outside, name: 'requests', kind: 'rollup', href: null }],
      skipped: [],
      notAnalyzed: ['refused'],
    });
  });
});
