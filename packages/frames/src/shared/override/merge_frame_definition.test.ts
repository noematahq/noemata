import { describe, expect, it } from 'vitest';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type { ViewTableDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { viewTableSource } from '@noemata/frames-schema/view/view_definition.ts';
import type {
  FrameDefinitionOverride,
  WorkflowDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import {
  mergeFrameDefinition,
  mergeWorkflowsFileDefinition,
  mergePageDefinition,
  mergeConnectorsFileDefinition,
  mergeResourcesFileDefinition,
  mergeTemplatesFileDefinition,
  mergeViewDefinition,
} from './merge_frame_definition.ts';

/** The `with` of whichever kind the entry is. */
const tableWith = (entry: ViewTableDefinition | undefined): Record<string, unknown> | undefined =>
  entry === undefined ? undefined : viewTableSource(entry).with;

function baseFrame(overrides: Partial<FrameDefinition> = {}): FrameDefinition {
  return {
    view: {
      tables: {
        logs: { table: { timestamp: 'Timestamp', with: { Sev: 'SeverityText' } } },
      },
    },
    ...overrides,
  };
}

describe('mergeFrameDefinition', () => {
  it('leaves the base untouched when the override is empty', () => {
    const base = baseFrame();
    const merged = mergeFrameDefinition(base, {});
    expect(merged).toEqual(base);
    expect(merged).not.toBe(base);
  });

  it('does not mutate the base definition', () => {
    const base = baseFrame();
    const snapshot = structuredClone(base);
    mergeFrameDefinition(base, {
      view: { tables: { logs: { table: { where: 'a = 1', with: { New: 'B' } } } } },
    });
    expect(base).toEqual(snapshot);
  });

  it('merges settings by key', () => {
    const base = baseFrame({ settings: { default_timerange: { from: 'now-24h' } } });
    expect(
      mergeFrameDefinition(base, { settings: { default_timerange: { from: 'now-1h' } } }).settings,
    ).toEqual({ default_timerange: { from: 'now-1h' } });
    // An override that touches something else leaves settings alone.
    expect(mergeFrameDefinition(base, { view: { tables: {} } }).settings).toEqual({
      default_timerange: { from: 'now-24h' },
    });
  });

  it('replaces scope.where and scope.inherit while preserving route params', () => {
    const base = baseFrame({ scope: { params: ['ServiceName'], where: "Tier = 'backend'" } });
    expect({
      where: mergeFrameDefinition(base, { scope: { where: "Tier = 'cache'" } }).scope,
      inherit: mergeFrameDefinition(base, { scope: { inherit: false } }).scope,
      added: mergeFrameDefinition(baseFrame(), { scope: { inherit: false } }).scope,
      untouched: mergeFrameDefinition(base, { view: { tables: {} } }).scope,
    }).toEqual({
      where: { params: ['ServiceName'], where: "Tier = 'cache'" },
      inherit: { params: ['ServiceName'], where: "Tier = 'backend'", inherit: false },
      added: { inherit: false },
      untouched: { params: ['ServiceName'], where: "Tier = 'backend'" },
    });
  });
});

describe('mergeViewDefinition', () => {
  it('adds a new table entry and keeps existing ones', () => {
    const merged = mergeViewDefinition(baseFrame().view, {
      tables: { errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } } },
    });
    expect(merged.tables).toEqual({
      logs: { table: { timestamp: 'Timestamp', with: { Sev: 'SeverityText' } } },
      errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } },
    });
  });

  it('merges a table entry field-wise: scalars replace, `with` merges by key', () => {
    const merged = mergeViewDefinition(baseFrame().view, {
      tables: {
        logs: {
          table: {
            timestamp: 'ObservedTimestamp',
            where: 'x = 1',
            with: { Body: 'Body' },
          },
        },
      },
    });
    expect(merged.tables.logs).toEqual({
      table: {
        // scalar fields replaced wholesale
        timestamp: 'ObservedTimestamp',
        where: 'x = 1',
        // `with` merged by key: base `Sev` kept, `Body` added
        with: { Sev: 'SeverityText', Body: 'Body' },
      },
    });
  });

  it('replaces a scalar within `with` wholesale', () => {
    const merged = mergeViewDefinition(baseFrame().view, {
      tables: { logs: { table: { with: { Sev: 'severityNumber' } } } },
    });
    expect(tableWith(merged.tables.logs)).toEqual({ Sev: 'severityNumber' });
  });

  it('merges imports by key and each import field-wise', () => {
    const base: FrameDefinition['view'] = {
      tables: {},
      imports: {
        '@clickhouse/views/parts': { tables: ['parts'], with: { A: '1' } },
      },
    };
    const merged = mergeViewDefinition(base, {
      imports: {
        '@clickhouse/views/parts': { tables: ['part_events'], with: { B: '2' } },
        '@other/view': { tables: ['t'] },
      },
    });
    expect(merged.imports).toEqual({
      '@clickhouse/views/parts': {
        // `tables` replaces wholesale, `with` merges by key
        tables: ['part_events'],
        with: { A: '1', B: '2' },
      },
      '@other/view': { tables: ['t'] },
    });
  });

  it('treats a kind change as a re-declaration, not a refinement', () => {
    // An entry that changes what its rows *are* shares no meaning with the old
    // one, so the override stands alone rather than inheriting `from` or the
    // base's scalars.
    const merged = mergeViewDefinition(baseFrame().view, {
      tables: { logs: { timeseries: { timestamp: 'TimeUnix', identity: ['ServiceName'] } } },
    });
    expect(merged.tables.logs).toEqual({
      timeseries: { timestamp: 'TimeUnix', identity: ['ServiceName'] },
    });
  });

  it('lets an overlay tweak a timeseries table without restating its identity', () => {
    // An overlay names only what it changes. Requiring `identity`/`timestamp`
    // there would make every overlay restate the base's and then drift from it.
    const base = baseFrame({
      view: {
        tables: {
          metrics: {
            timeseries: {
              from: 'otel_metrics_sum',
              timestamp: 'TimeUnix',
              identity: ['ServiceName', 'MetricName'],
              with: { Kind: 'MetricName' },
            },
          },
        },
      },
    }).view;
    const merged = mergeViewDefinition(base, {
      tables: { metrics: { timeseries: { where: "ServiceName = 'x'" } } },
    });
    expect(merged.tables.metrics).toEqual({
      timeseries: {
        from: 'otel_metrics_sum',
        timestamp: 'TimeUnix',
        identity: ['ServiceName', 'MetricName'],
        where: "ServiceName = 'x'",
        with: { Kind: 'MetricName' },
      },
    });
  });

  it('takes the view of the override when the base states no view or a view that is no object', () => {
    const view = { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } };
    const merge = (base: unknown) => mergeFrameDefinition(base as FrameDefinition, { view }).view;
    expect({
      absent: merge({}),
      null: merge({ view: null }),
      text: merge({ view: 'logs' }),
      incomplete: mergeFrameDefinition({} as FrameDefinition, { view: { imports: {} } }).view,
    }).toEqual({ absent: view, null: view, text: view, incomplete: { imports: {} } });
    expect(merge({})).toBe(view);
  });

  it('takes the import entry of the override when the entry of the base is no object', () => {
    const base = {
      tables: {},
      imports: { '@other/view': 'logs', '@kept/view': 'spans' },
    } as unknown as FrameDefinition['view'];
    expect(
      mergeViewDefinition(base, { imports: { '@other/view': { tables: ['logs'] } } }).imports,
    ).toEqual({ '@other/view': { tables: ['logs'] }, '@kept/view': 'spans' });
  });

  it('never drops the required `tables` key', () => {
    const merged = mergeViewDefinition(baseFrame().view, { imports: { '@other/view': {} } });
    expect(merged.tables).toEqual({
      logs: { table: { timestamp: 'Timestamp', with: { Sev: 'SeverityText' } } },
    });
  });
});

describe('mergePageDefinition', () => {
  function basePage(): PageDefinition {
    return { title: 'Page', page: { '@block/fragment': [] } };
  }

  it('folds routes.children by key, replacing a named section and adding a new one', () => {
    const merged = mergePageDefinition(
      {
        ...basePage(),
        routes: {
          default: 'overview',
          children: {
            overview: { title: 'Overview', '@block/text': 'base' },
            cpu: { title: 'CPU', '@block/fragment': [] },
          },
        },
      },
      {
        routes: {
          default: 'cpu',
          children: {
            cpu: { title: 'Processor', '@block/fragment': [] },
            disk: { title: 'Disk', '@block/fragment': [] },
          },
        },
      },
    );
    expect(merged.routes?.default).toBe('cpu');
    expect(
      Object.fromEntries(
        Object.entries(merged.routes?.children ?? {}).map(([key, section]) => [key, section.title]),
      ),
    ).toEqual({ overview: 'Overview', cpu: 'Processor', disk: 'Disk' });
  });

  it('declares no routes when an overlay sets only a default', () => {
    // `children` is required, so minting an empty map would fail the base
    // schema on a value the author never wrote.
    const merged = mergePageDefinition(basePage(), { routes: { default: 'overview' } });
    expect(merged.routes).toBeUndefined();
  });

  it('leaves routes alone when the override declares none', () => {
    const merged = mergePageDefinition(
      {
        ...basePage(),
        routes: { children: { overview: { title: 'Overview', '@block/fragment': [] } } },
      },
      { title: 'New' },
    );
    expect(Object.keys(merged.routes?.children ?? {})).toEqual(['overview']);
  });

  it('replaces title and page, merges templates', () => {
    const merged = mergePageDefinition(basePage(), {
      title: 'New',
      page: { '@block/md': 'x' },
    });
    expect(merged).toEqual({
      title: 'New',
      page: { '@block/md': 'x' },
    });
  });

  it('keeps the base page when the override omits it', () => {
    const merged = mergePageDefinition(basePage(), { title: 'New' });
    expect(merged.page).toEqual({ '@block/fragment': [] });
  });
});

describe('mergeTemplatesFileDefinition', () => {
  it('merges the templates payload by key', () => {
    const pod = { reference: { column: { table: 'logs', expression: 'K8sPodName' } } };
    const base: TemplatesFileDefinition = {
      templates: {
        blocks: { a: { reference: { '@block/fragment': null } } },
        resources: { pod },
      },
    };
    const merged = mergeTemplatesFileDefinition(base, {
      templates: { blocks: { b: { reference: { '@block/fragment': [] } } } },
    });
    expect(merged.templates).toEqual({
      blocks: {
        a: { reference: { '@block/fragment': null } },
        b: { reference: { '@block/fragment': [] } },
      },
      resources: { pod },
    });
  });
});

describe('merge invariants', () => {
  it('an override only adds or replaces — it never deletes a base key', () => {
    const base = baseFrame({
      view: {
        tables: {
          logs: { table: { timestamp: 'Timestamp', with: { Sev: 'SeverityText', Keep: 'K' } } },
        },
      },
    });
    const override: FrameDefinitionOverride = {
      view: { tables: { logs: { table: { with: { Sev: 'x' } } } } },
    };
    const merged = mergeFrameDefinition(base, override);
    // `Keep` survives even though the override's `with` didn't mention it.
    expect(tableWith(merged.view.tables.logs)).toEqual({ Sev: 'x', Keep: 'K' });
  });
});

describe('mergeWorkflowsFileDefinition', () => {
  const base: WorkflowsFileDefinition = {
    workflows: {
      rule: {
        title: 'Rule',
        enabled: false,
        schedule: { every: '5m' },
        timeout: '1m',
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
    },
  };

  it('replaces each present field wholesale — presence decides, values like false included', () => {
    const merged = mergeWorkflowsFileDefinition(base, {
      workflows: {
        rule: {
          enabled: true,
          schedule: false,
          timeout: '2m',
          execute: { steps: [{ '@expr/literal': 2 }] },
        },
      },
    });
    expect(merged.workflows.rule).toEqual({
      title: 'Rule',
      enabled: true,
      schedule: false,
      timeout: '2m',
      execute: { steps: [{ '@expr/literal': 2 }] },
    });
    // An untouched base and an empty override pass through unchanged.
    expect(mergeWorkflowsFileDefinition(base, {})).toBe(base);
  });

  it('keeps the fields an override cannot set, in the authored key order', () => {
    const described: WorkflowsFileDefinition = {
      workflows: {
        rule: {
          title: 'Rule',
          description: 'Counts errors.',
          guide: '# Reading the rule',
          enabled: false,
          schedule: { every: '5m' },
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
      },
    };
    const merged = mergeWorkflowsFileDefinition(described, {
      workflows: { rule: { enabled: true } },
    });
    expect(merged.workflows.rule).toEqual({ ...described.workflows.rule, enabled: true });
    expect(Object.keys(merged.workflows.rule)).toEqual(Object.keys(described.workflows.rule));
  });

  it('skips an `enabled`-only entry for a name the base lacks and adds a complete one', () => {
    const added: WorkflowDefinitionOverride = {
      title: 'Added',
      enabled: true,
      schedule: { every: '5m' },
      execute: { steps: [{ '@expr/literal': 3 }] },
    };
    expect(
      Object.keys(
        mergeWorkflowsFileDefinition(base, {
          workflows: { removed: { enabled: false }, added },
        }).workflows,
      ),
    ).toEqual(['rule', 'added']);
  });
});

describe('mergeResourcesFileDefinition', () => {
  it('merges matching kinds and uses full entries for uses, kind changes, or new keys', () => {
    expect(
      mergeResourcesFileDefinition(
        {
          resources: {
            red: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: ['Requests'],
                variants: { '1m': { grain: '1m' } },
              },
            },
            pod: {
              enabled: true,
              column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
            },
            slow: { enabled: true, use: { ref: '#/resource/slow', params: { threshold_ms: 500 } } },
          },
        },
        {
          resources: {
            red: { rollup: { variants: { '1m': { grain: '1m', retention: '90d' } } } },
            pod: { enabled: true, projection: { table: 'logs', order_by: ['Timestamp'] } },
            slow: { enabled: true, use: { ref: '#/resource/slow' } },
            body: { enabled: true, column: { table: 'logs', expression: 'Body', index: 'text' } },
          },
        },
      ),
    ).toEqual({
      resources: {
        red: {
          enabled: true,
          rollup: {
            from: 'spans',
            dimensions: ['ServiceName'],
            measures: ['Requests'],
            variants: { '1m': { grain: '1m', retention: '90d' } },
          },
        },
        pod: { enabled: true, projection: { table: 'logs', order_by: ['Timestamp'] } },
        slow: { enabled: true, use: { ref: '#/resource/slow' } },
        body: { enabled: true, column: { table: 'logs', expression: 'Body', index: 'text' } },
      },
    });
  });

  it('sets `enabled` alone and keeps the base value when an override omits it', () => {
    const column = { table: 'logs', expression: 'Body' };
    expect(
      mergeResourcesFileDefinition(
        {
          resources: {
            off: { enabled: false, column },
            indexed: { enabled: false, column },
            templated: { enabled: false, use: '#/resource/slow' },
            expressed: { enabled: { '@expr/literal': true }, column },
            expressed_indexed: { enabled: { '@expr/literal': true }, column },
          },
        },
        {
          resources: {
            off: { enabled: true },
            indexed: { column: { index: 'text' } },
            templated: { enabled: true, use: '#/resource/fast' },
            expressed: { enabled: false },
            expressed_indexed: { column: { index: 'text' } },
          },
        },
      ),
    ).toEqual({
      resources: {
        off: { enabled: true, column },
        indexed: { enabled: false, column: { ...column, index: 'text' } },
        templated: { enabled: true, use: '#/resource/fast' },
        expressed: { enabled: false, column },
        expressed_indexed: {
          enabled: { '@expr/literal': true },
          column: { ...column, index: 'text' },
        },
      },
    });
  });

  it('skips an `enabled`-only entry for a name the base lacks', () => {
    const column = { table: 'logs', expression: 'Body' };
    expect(
      mergeResourcesFileDefinition(
        { resources: { kept: { enabled: true, column } } },
        { resources: { removed: { enabled: false } } },
      ),
    ).toEqual({ resources: { kept: { enabled: true, column } } });
  });

  it('merges templates by key', () => {
    const column = (value: string) => ({
      reference: { column: { table: 'logs', expression: value } },
    });
    expect(
      mergeResourcesFileDefinition(
        {
          resources: {},
          templates: { resources: { fine: column('Body'), coarse: column('ServiceName') } },
        },
        { templates: { resources: { coarse: column('Timestamp') } } },
      ),
    ).toEqual({
      resources: {},
      templates: { resources: { fine: column('Body'), coarse: column('Timestamp') } },
    });
  });
});

describe('mergeConnectorsFileDefinition', () => {
  it('merges inline fields, replaces a use, enables entries, and folds templates by key', () => {
    expect(
      mergeConnectorsFileDefinition(
        {
          connectors: {
            log: {
              enabled: true,
              description: 'Logs.',
              execute: { '@expr/log': { message: 'a' } },
            },
            ops: { enabled: false, use: { ref: './p.connectors.json#post', params: { c: 1 } } },
            keep: { enabled: true, use: './p.connectors.json#plain' },
          },
          templates: { connectors: { a: { reference: { execute: { '@expr/log': {} } } } } },
        },
        {
          connectors: {
            log: { description: 'Logs more.' },
            ops: { enabled: true },
            keep: { execute: { '@expr/log': { message: 'inline now' } } },
            added: { enabled: true, use: './p.connectors.json#plain' },
          },
          templates: { connectors: { b: { reference: { execute: { '@expr/log': {} } } } } },
        },
      ),
    ).toEqual({
      connectors: {
        log: {
          enabled: true,
          description: 'Logs more.',
          execute: { '@expr/log': { message: 'a' } },
        },
        ops: { enabled: true, use: { ref: './p.connectors.json#post', params: { c: 1 } } },
        keep: { enabled: true, execute: { '@expr/log': { message: 'inline now' } } },
        added: { enabled: true, use: './p.connectors.json#plain' },
      },
      templates: {
        connectors: {
          a: { reference: { execute: { '@expr/log': {} } } },
          b: { reference: { execute: { '@expr/log': {} } } },
        },
      },
    });
  });

  it('skips an `enabled`-only entry for a name the base lacks', () => {
    const kept = { enabled: true, use: './p.connectors.json#plain' };
    expect(
      mergeConnectorsFileDefinition(
        { connectors: { kept } },
        { connectors: { removed: { enabled: true } } },
      ),
    ).toEqual({ connectors: { kept } });
  });
});
