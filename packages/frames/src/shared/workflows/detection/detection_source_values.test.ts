import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { detectionSourceValues, type SourceProjection } from './detection_source_values.ts';

const grouped = (groupBy: string[], aggregateScalars: readonly string[] = []) => ({
  groupBy,
  outputColumns: ['value'],
  aggregateScalars,
  projectable: true,
});

const summarize = (projections: readonly SourceProjection[]) =>
  projections.map(({ name, carried }) => ({ name, carried }));

describe('detectionSourceValues', () => {
  test('projects source aggregates in the alert body and reads them on the output rows', () => {
    const { projections, body } = detectionSourceValues(
      testInterning.cached,
      { alert: { body: { sql: "if(Service = '<fleet>', toString(any(Services)), Service)" } } },
      grouped(['Service']),
      testDialect,
    );
    expect({ projections: summarize(projections), body }).toEqual({
      projections: [{ name: 'noemata.internal.source.0', carried: false }],
      body: {
        sql: "CASE WHEN Service = '<fleet>' THEN `noemata.internal.source.0` ELSE Service END",
      },
    });
  });

  test('projects source aggregates nested in a recommendation body', () => {
    const { projections, recommend } = detectionSourceValues(
      testInterning.cached,
      {
        recommend: {
          title: { literal: 'Review' },
          body: { sql: "concat('Update ', ServiceName, ' from ', any(Version))" },
        },
      },
      grouped(['ServiceName']),
      testDialect,
    );
    expect({ projections: summarize(projections), body: recommend?.body }).toEqual({
      projections: [{ name: 'noemata.internal.source.0', carried: false }],
      body: { sql: "concat('Update ', ServiceName, ' from ', `noemata.internal.source.0`)" },
    });
  });

  test('carries resource attributes that aggregate source columns', () => {
    const { projections, resource_attributes } = detectionSourceValues(
      testInterning.cached,
      {
        attributes: { last_operation: { sql: 'argMax(SpanName, Timestamp)' } },
        resource_attributes: {
          'k8s.node.name': { sql: 'any(K8sNodeName)' },
          'deployment.environment.name': { literal: 'production' },
        },
      },
      grouped(['K8sPodUid']),
      testDialect,
    );
    expect({ projections: summarize(projections), resource_attributes }).toEqual({
      projections: [
        { name: 'noemata.internal.source.0', carried: false },
        { name: 'noemata.internal.source.1', carried: true },
      ],
      resource_attributes: {
        'k8s.node.name': { sql: '`noemata.internal.source.1`' },
        'deployment.environment.name': { literal: 'production' },
      },
    });
  });

  test('leaves values that only read group and output columns unchanged', () => {
    const { projections, body, resource_attributes } = detectionSourceValues(
      testInterning.cached,
      {
        alert: { body: { sql: "concat(Service, ' fired')" } },
        resource_attributes: { 'service.name': { sql: 'Service' } },
      },
      grouped(['Service']),
      testDialect,
    );
    expect({ projections, body, resource_attributes }).toEqual({
      projections: [],
      body: { sql: "concat(Service, ' fired')" },
      resource_attributes: { 'service.name': { sql: 'Service' } },
    });
  });

  test('projects an aggregate view scalar that a value reads by name', () => {
    const { projections, recommend } = detectionSourceValues(
      testInterning.cached,
      {
        recommend: {
          title: { literal: 'Speed up the hook' },
          body: { literal: 'Reduce the time spent in this hook.' },
          attributes: {
            estimated_impact: { sql: 'HookDurationP95 / 1000' },
            hook: { sql: "concat(HookName, ': ', toString(HookDurationP95))" },
          },
        },
      },
      grouped(['HookName'], ['HookDurationP95']),
      testDialect,
    );
    expect({ projections: summarize(projections), attributes: recommend?.attributes }).toEqual({
      projections: [
        { name: 'noemata.internal.source.0', carried: false },
        { name: 'noemata.internal.source.1', carried: false },
      ],
      attributes: {
        estimated_impact: { sql: '`noemata.internal.source.0`' },
        hook: { sql: "concat(HookName, ': ', `noemata.internal.source.1`)" },
      },
    });
  });

  test('rejects a bare read of a source column the grouped evaluation discards', () => {
    expect(() =>
      detectionSourceValues(
        testInterning.cached,
        { resource_attributes: { 'k8s.node.name': { sql: 'K8sNodeName' } } },
        grouped(['K8sPodName']),
        testDialect,
      ),
    ).toThrow(
      '"K8sNodeName" reads source column "K8sNodeName", which the grouped evaluation does not output; aggregate it (for example any(K8sNodeName)) or add it to group_by.',
    );
  });

  test('rejects source aggregates on a variant that cannot project them', () => {
    expect(() =>
      detectionSourceValues(
        testInterning.cached,
        { resource_attributes: { 'service.version': { sql: 'any(ServiceVersion)' } } },
        {
          groupBy: ['ServiceName'],
          outputColumns: [],
          aggregateScalars: [],
          projectable: false,
        },
        testDialect,
      ),
    ).toThrow(
      '"any(ServiceVersion)" aggregates source columns, which this detection cannot project',
    );
    expect(() =>
      detectionSourceValues(
        testInterning.cached,
        { attributes: { duration: { sql: 'DurationP95' } } },
        {
          groupBy: ['ServiceName'],
          outputColumns: ['value'],
          aggregateScalars: ['DurationP95'],
          projectable: false,
        },
        testDialect,
      ),
    ).toThrow('"DurationP95" aggregates source columns, which this detection cannot project');
    expect(() =>
      detectionSourceValues(
        testInterning.cached,
        { attributes: { 'subject.service.name': { sql: 'ServiceName' } } },
        {
          groupBy: ['ServiceName'],
          outputColumns: ['value'],
          aggregateScalars: [],
          projectable: false,
        },
        testDialect,
      ),
    ).not.toThrow();
  });
});
