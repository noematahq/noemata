import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const PACKS = {
  opentelemetry: '../../integrations/opentelemetry/frames',
  k8s: '../../integrations/opentelemetry/frames/k8s',
  clickhouse: '../../integrations/clickhouse/frames',
  claude_code: '../../integrations/claude_code/frames',
  codex: '../../integrations/codex/frames',
};

interface ReportWorkflow {
  enabled: boolean;
  execute: {
    steps: Array<
      | { '@expr/query': unknown }
      | { '@expr/emit': { log: { event_name: string; attributes: Record<string, unknown> } } }
    >;
  };
}

it('uses measured host and brief cadences', () => {
  const schedules = Object.fromEntries(
    [
      ['hosts/detectors.workflows.json', 'host_stopped_reporting'],
      ['reports.workflows.json', 'alert_brief'],
    ].map(([file, name]) => {
      const config = JSON.parse(
        readFileSync(new URL(`${PACKS.opentelemetry}/${file}`, import.meta.url), 'utf8'),
      );
      return [name, config.workflows[name!].schedule];
    }),
  );
  expect(schedules).toEqual({
    host_stopped_reporting: { every: '5m', delay: '30s' },
    alert_brief: { every: '15m' },
  });
});

it('ships every report inline with its record convention', () => {
  const catalog = Object.fromEntries(
    Object.entries(PACKS).map(([pack, path]) => {
      const config = JSON.parse(
        readFileSync(new URL(`${path}/reports.workflows.json`, import.meta.url), 'utf8'),
      ) as {
        workflows: Record<string, ReportWorkflow>;
      };
      for (const [name, workflow] of Object.entries(config.workflows)) {
        expect(workflow).not.toHaveProperty('use');
        const emit = workflow.execute.steps.at(-1);
        if (emit === undefined || !('@expr/emit' in emit)) {
          throw new Error(`${pack} ${name} does not end with @expr/emit`);
        }
        const log = emit['@expr/emit'].log;
        expect(log).toMatchObject({
          event_name: name === 'alert_brief' ? 'noemata.brief' : 'noemata.report',
          attributes: { 'report.kind': { literal: name } },
        });
        if (name === 'alert_brief') {
          expect(log.attributes['brief.for']).toEqual({ sql: 'AlertId' });
        }
      }
      return [
        pack,
        Object.fromEntries(
          Object.entries(config.workflows)
            .sort()
            .map(([name, config]) => [name, config.enabled]),
        ),
      ];
    }),
  );
  expect(catalog).toEqual({
    opentelemetry: {
      alert_brief: true,
      daily_changes_digest: true,
      escalation_reminder: false,
      open_alerts_digest: true,
      recommendations_digest: true,
    },
    k8s: { weekly_rightsizing_report: true },
    clickhouse: { weekly_storage_report: true },
    claude_code: { weekly_usage_report: true },
    codex: { weekly_usage_report: true },
  });
});
