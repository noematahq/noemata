import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ALERT_LEVEL_SEVERITY } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { DetectionExtract } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionGroupIdentity, detectionIdentityAttributes } from './detection_record.ts';
import { extractEmitProps } from './prepare_extract_emit.ts';

const COLUMNS = ['_ts', 'EventName', 'Body', 'SeverityLevel', 'ServiceName', 'level'];

const SEVERITY = { lookup: { column: 'level', values: ALERT_LEVEL_SEVERITY, fallback: 'info' } };

function detection(overrides: Partial<DetectionExtract> = {}): DetectionExtract {
  return {
    from: 'logs',
    alert: { levels: { critical: 'SeverityLevel >= 17' } },
    emit: { log: {} },
    ...overrides,
  };
}

function prepareExtractEmit(options: { detection: DetectionExtract; columns: string[] }) {
  const emit = options.detection.emit;
  if (emit === undefined || typeof emit === 'boolean') {
    throw new Error('test requires an authored emit');
  }
  const [props] = extractEmitProps(testInterning.cached, {
    detection: options.detection,
    emit,
    observedRoute: null,
  }).over(options.columns);
  return props;
}

describe('prepareExtractEmit', () => {
  test('folds the conventions over the output columns as column reads and in-memory computes', () => {
    const prepared = prepareExtractEmit({ detection: detection(), columns: COLUMNS });
    expect(prepared).toEqual({
      log: {
        event_name: 'noemata.detection.extract',
        time: { identifier: '_ts' },
        body: { identifier: 'Body' },
        severity: SEVERITY,
        attributes: {
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, []),
            undefined,
            {},
          ),
          SeverityLevel: { identifier: 'SeverityLevel' },
          ServiceName: { identifier: 'ServiceName' },
          'noemata.extract.source.event_name': { identifier: 'EventName' },
          'noemata.alert.level': { identifier: 'level' },
          'noemata.alert.condition': {
            expression: q.uncached.case({
              operand: q.uncached.ident('level'),
              branches: [
                {
                  when: q.uncached.string('critical'),
                  then: q.uncached.string('SeverityLevel >= 17'),
                },
              ],
              else: q.uncached.null(),
            }),
          },
        },
      },
    });

    expect(structuredClone(prepared)).toEqual(prepared);
  });

  test('keeps authored fields, layers detection attributes under emit attributes, and stamps last', () => {
    const prepared = prepareExtractEmit({
      detection: detection({
        attributes: {
          'subject.type': { literal: 'kubernetes.resource' },
          ServiceName: { literal: 'from-detection' },
        },
        resource_attributes: { 'service.name': { literal: 'k8s' } },
        id: 'EventId',
        emit: {
          log: {
            event_name: 'noemata.detection.extract',
            severity: 'debug',
            body: { handlebars: '{{ServiceName}}' },
            time: 1_700_000_000_000,
            attributes: {
              ...detectionIdentityAttributes(
                'extract',
                new DetectionGroupIdentity(testInterning.cached, []),
                undefined,
                {},
              ),
              ServiceName: { literal: 'from-emit' },
              'noemata.extract.source.event_name': { literal: 'spoofed' },
            },
          },
        },
      }),
      columns: COLUMNS,
    });
    expect(prepared).toEqual({
      log: {
        event_name: 'noemata.detection.extract',
        severity: 'debug',
        body: { handlebars: '{{ServiceName}}' },
        time: 1_700_000_000_000,
        id: { sql: 'EventId' },
        resource_attributes: { 'service.name': { literal: 'k8s' } },
        attributes: {
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, []),
            undefined,
            {},
          ),
          SeverityLevel: { identifier: 'SeverityLevel' },
          'subject.type': { literal: 'kubernetes.resource' },
          // The emit-level map wins over the detection-level one…
          ServiceName: { literal: 'from-emit' },
          // …and the variant stamps win over both.
          'noemata.extract.source.event_name': { identifier: 'EventName' },
          'noemata.alert.level': { identifier: 'level' },
          'noemata.alert.condition': {
            expression: q.uncached.case({
              operand: q.uncached.ident('level'),
              branches: [
                {
                  when: q.uncached.string('critical'),
                  then: q.uncached.string('SeverityLevel >= 17'),
                },
              ],
              else: q.uncached.null(),
            }),
          },
        },
      },
    });
  });

  test('an unclassified copy stamps no level and defaults no severity', () => {
    const prepared = prepareExtractEmit({
      detection: detection({ alert: undefined }),
      columns: ['Timestamp', 'ServiceName'],
    });
    expect(prepared).toEqual({
      log: {
        event_name: 'noemata.detection.extract',
        time: { identifier: 'Timestamp' },
        attributes: {
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, []),
            undefined,
            {},
          ),
          ServiceName: { identifier: 'ServiceName' },
        },
      },
    });
  });

  test('reserved column names are dropped; any other name reads by identifier', () => {
    const prepared = prepareExtractEmit({
      detection: detection({ alert: undefined }),
      columns: ['noemata.event.id', 'k8s.pod.name'],
    });
    expect(prepared).toEqual({
      log: {
        event_name: 'noemata.detection.extract',
        attributes: {
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, []),
            undefined,
            {},
          ),
          'k8s.pod.name': { identifier: 'k8s.pod.name' },
        },
      },
    });
  });

  test('multi: the base keeps only the row-set controls, every child carries the merged fold', () => {
    const prepared = prepareExtractEmit({
      detection: detection({
        emit: {
          multi: {
            where: "level IS NOT NULL AND level != ''",
            events: [{ log: { event_name: 'acme.copy' } }, { log: {} }],
          },
        },
      }),
      columns: COLUMNS,
    });
    const child = {
      time: { identifier: '_ts' },
      body: { identifier: 'Body' },
      severity: SEVERITY,
      attributes: {
        ...detectionIdentityAttributes(
          'extract',
          new DetectionGroupIdentity(testInterning.cached, []),
          undefined,
          {},
        ),
        SeverityLevel: { identifier: 'SeverityLevel' },
        ServiceName: { identifier: 'ServiceName' },
        'noemata.extract.source.event_name': { identifier: 'EventName' },
        'noemata.alert.level': { identifier: 'level' },
        'noemata.alert.condition': {
          expression: q.uncached.case({
            operand: q.uncached.ident('level'),
            branches: [
              {
                when: q.uncached.string('critical'),
                then: q.uncached.string('SeverityLevel >= 17'),
              },
            ],
            else: q.uncached.null(),
          }),
        },
      },
    };
    expect(prepared).toEqual({
      multi: {
        where: "level IS NOT NULL AND level != ''",
        events: [
          { log: { event_name: 'acme.copy', ...child } },
          { log: { event_name: 'noemata.detection.extract', ...child } },
        ],
      },
    });
  });

  test('a metric child folds only the group columns, and never the row-time default', () => {
    const prepared = prepareExtractEmit({
      detection: detection({
        group_by: 'ServiceName',
        attributes: { 'subject.type': { literal: 'service' } },
        emit: {
          multi: {
            events: [
              { log: {} },
              { metric_gauge: { name: 'acme.copies', value: 'SeverityLevel' } },
            ],
          },
        },
      }),
      columns: COLUMNS,
    });
    if (!('multi' in prepared)) {
      throw new Error('expected a multi emit');
    }
    expect(prepared.multi.events[1]).toEqual({
      metric_gauge: {
        name: 'acme.copies',
        value: 'SeverityLevel',
        attributes: {
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, []),
            undefined,
            {},
          ),
          ...detectionIdentityAttributes(
            'extract',
            new DetectionGroupIdentity(testInterning.cached, ['ServiceName']),
            undefined,
            {},
          ),
          'subject.type': { literal: 'service' },
        },
      },
    });
  });
});
