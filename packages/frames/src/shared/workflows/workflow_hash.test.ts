import { describe, expect, test } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { stringify } from '@noemata/std/stringify.ts';
import type { DetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { NormalizedWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { computeWorkflowHash } from './workflow_hash.ts';

const detect: DetectionDefinition = {
  extract: {
    from: 'logs',
    where: 'SeverityLevel >= 13',
    emit: { log: {} },
  },
};

describe('workflowHash', () => {
  test('is the SHA-256 hex of the stable JSON encoding of its inputs', () => {
    expect(computeWorkflowHash({ execute: { detect }, schedule: false })).toBe(
      bytesToHex(sha256(new TextEncoder().encode(stringify([{ detect }, null, {}])))),
    );
  });

  test('is stable across key order and re-computation, and ignores the workflow ref', () => {
    const reordered: DetectionDefinition = {
      extract: { emit: { log: {} }, where: 'SeverityLevel >= 13', from: 'logs' },
    };
    const hash = computeWorkflowHash({
      execute: { detect },
      schedule: { every: '1m' },
    });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeWorkflowHash({
        execute: { detect: reordered },
        schedule: { every: '1m' },
      }),
    ).toBe(hash);
  });

  test('changes when the detection body or the occurrence grid changes', () => {
    const base = computeWorkflowHash({
      execute: { detect },
      schedule: { every: '1m' },
    });
    const edited: DetectionDefinition = {
      extract: { ...detect.extract, where: 'SeverityLevel >= 17' },
    };
    const hashes = {
      'edited body':
        computeWorkflowHash({
          execute: { detect: edited },
          schedule: { every: '1m' },
        }) === base,
      'wider grid':
        computeWorkflowHash({ execute: { detect }, schedule: { every: '5m' } }) === base,
      'added delay':
        computeWorkflowHash({
          execute: { detect },
          schedule: { every: '1m', delay: '30s' },
        }) === base,
      'no schedule': computeWorkflowHash({ execute: { detect }, schedule: false }) === base,
    };
    expect(hashes).toEqual({
      'edited body': false,
      'wider grid': false,
      'added delay': false,
      'no schedule': false,
    });
  });

  test('includes lookback, literal parameters, and calendar timezone', () => {
    const base = computeWorkflowHash({
      execute: { detect },
      schedule: { every: '1m' },
    });
    expect(
      computeWorkflowHash({
        execute: { detect },
        schedule: { every: '1m', window: '5m' },
      }),
    ).not.toBe(base);
    expect(
      computeWorkflowHash({
        execute: { detect },
        schedule: { every: '1m' },
        params: { service: 'checkout' },
      }),
    ).not.toBe(base);
    expect(
      computeWorkflowHash({
        execute: { detect },
        schedule: { every: { day: {} }, timezone: 'Europe/Amsterdam' },
      }),
    ).not.toBe(
      computeWorkflowHash({
        execute: { detect },
        schedule: { every: { day: {} }, timezone: 'UTC' },
      }),
    );
  });

  test('hashes the UTC timezone as absent, which keeps hashes that predate the UTC default', () => {
    expect(
      computeWorkflowHash({
        execute: { detect },
        schedule: { every: { day: {} }, timezone: 'UTC' },
      }),
    ).toMatchInlineSnapshot(`"948c1ef0fc9db9bf52f9ba4f56624bf789acce5fda98b4a62d6bf99a38818983"`);
  });

  test('fingerprints step executions', () => {
    const execute: NormalizedWorkflowExecute = { steps: [{ '@expr/literal': 1 }] };
    const base = computeWorkflowHash({ execute, schedule: { every: '1m' } });
    expect(
      computeWorkflowHash({
        execute: { steps: [{ '@expr/literal': 2 }] },
        schedule: { every: '1m' },
      }),
    ).not.toBe(base);
  });
});
