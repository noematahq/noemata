import { describe, expect, it } from 'vitest';
import { parseCommandArguments } from '@noemata/command-line/parse_command_arguments.ts';
import { RESOURCE_ANALYZE_SPEC } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { reportAnalyze } from '../commands/command_reports.ts';

describe('resource analyze', () => {
  it('parses the flags into the options', () => {
    expect(
      parseCommandArguments(RESOURCE_ANALYZE_SPEC.cli!, [
        '--window',
        '6h',
        '--resource-ref',
        '@frames/a.resources.json#x',
        '--resource-ref',
        '@frames/a.resources.json#y',
        '--no-disabled',
        '--by',
        'consumer',
        '--demands',
        '[{"plan":"p","demand":"{}"}]',
        '--query-executions',
        '[]',
      ]),
    ).toEqual({
      window: '6h',
      resource_refs: ['@frames/a.resources.json#x', '@frames/a.resources.json#y'],
      include_disabled: false,
      by: 'consumer',
      demands: [{ plan: 'p', demand: '{}' }],
      executions: [],
    });
  });

  it('prints the declarations an analyzed plan reads, ordered by answered server time, and counts the others', () => {
    const cost = { executions: 3, read_rows: 300, read_bytes: 3000, server_ms: 12 };
    expect(
      reportAnalyze({
        args: {},
        result: {
          declarations: [
            {
              ref: '@frames/a.resources.json#red',
              kind: 'rollup',
              enabled: false,
              source: 'file',
              answered: [{ plan: 'p1', ...cost, consumers: [{ consumer: null, ...cost }] }],
              answered_totals: cost,
              skipped: [{ code: 'dimension', plans: 2 }],
            },
            {
              ref: '@frames/a.resources.json#unread',
              kind: 'column',
              enabled: true,
              source: 'file',
              answered: [],
              answered_totals: { executions: 0, read_rows: 0, read_bytes: 0, server_ms: 0 },
              skipped: [],
            },
          ],
          consumers: [],
          not_analyzed: [{ reason: 'no_demand', plans: 1, ...cost }],
          unbound_placeholder_plans: 2,
          levels_without_view_table: 1,
          totals: { executions: 6, read_rows: 600, read_bytes: 6000, server_ms: 24 },
        },
      }).summary.split('\n'),
    ).toEqual([
      'Declaration                   Kind    State     Plans  Executions  Server ms  Read bytes  Skipped',
      '@frames/a.resources.json#red  rollup  disabled  1      3           12         3000        dimension 2',
      'No analyzed plan reads the table of 1 other declaration.',
      'Not analyzed (no_demand): 1 plan, 3 executions, 12 server ms.',
      '2 analyzed plans read a placeholder without a value, such as a page filter; the outcome does not depend on its value.',
      '1 level compiled without the view table its record names; each declaration compiled over its own view table, which routing may not reach from the level.',
      'Analyzed 2 declarations over 6 executions. Costs are those of whole statements, an upper bound on what a declaration saves.',
    ]);
  });

  it('prints each page and workflow with the declarations that answer its plans', () => {
    const cost = (executions: number, serverMs: number) => ({
      executions,
      read_rows: executions * 100,
      read_bytes: executions * 1000,
      server_ms: serverMs,
    });
    expect(
      reportAnalyze({
        args: { by: 'consumer' },
        result: {
          declarations: [],
          consumers: [
            {
              consumer: { page: { frame_id: '@opentelemetry/services' } },
              totals: cost(5, 40),
              declarations: [{ ref: '@frames/a.resources.json#red', ...cost(3, 30) }],
            },
            {
              consumer: { workflow: { ref: '@frames/a.workflows.json#w' } },
              totals: cost(1, 7),
              declarations: [],
            },
          ],
          not_analyzed: [],
          unbound_placeholder_plans: 0,
          levels_without_view_table: 0,
          totals: cost(6, 47),
        },
      }).summary.split('\n'),
    ).toEqual([
      'Consumer                    Kind      Executions  Server ms  Answered by',
      '@opentelemetry/services     page      5           40         @frames/a.resources.json#red (30 server ms)',
      '@frames/a.workflows.json#w  workflow  1           7',
      'Analyzed 0 declarations over 6 executions. Costs are those of whole statements, an upper bound on what a declaration saves.',
    ]);
  });
});
