import { describe, it, expect } from 'vitest';
import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameParamIssue } from './frame_param_validation.ts';
import {
  attachParamSources,
  FrameParamError,
  validateFrameParamValues,
} from './frame_param_validation.ts';

const service: FrameParam = { name: 'ServiceName', column: 'ServiceName' };
const env: FrameParam = { name: 'Env', column: 'deployment_environment' };

describe('validateFrameParamValues', () => {
  it('returns no issues when every param is present as a string, keyed by name', () => {
    expect(validateFrameParamValues([service, env], { ServiceName: 'web', Env: 'prod' })).toEqual(
      [],
    );
  });

  it('flags a missing param', () => {
    const issues = validateFrameParamValues([service, env], { ServiceName: 'web' });
    expect(issues).toEqual([
      { name: 'Env', kind: 'required_missing', message: expect.any(String) },
    ]);
  });

  it('flags a type mismatch', () => {
    const issues = validateFrameParamValues([service], { ServiceName: 42 });
    expect(issues).toEqual([
      { name: 'ServiceName', kind: 'type_mismatch', message: expect.any(String) },
    ]);
  });

  it('ignores unknown keys by default (open param set)', () => {
    expect(validateFrameParamValues([env], { Env: 'prod', extra: 'x' })).toEqual([]);
  });

  it('flags unknown keys when rejectUnknown is set (closed param set)', () => {
    const issues = validateFrameParamValues(
      [env],
      { Env: 'prod', extra: 'x' },
      {
        rejectUnknown: true,
      },
    );
    expect(issues).toEqual([{ name: 'extra', kind: 'unknown', message: expect.any(String) }]);
  });
});

describe('attachParamSources', () => {
  it('attaches a resolved source and leaves unresolved issues untouched', () => {
    const issues: FrameParamIssue[] = [
      { name: 'ServiceName', kind: 'required_missing', message: 'missing' },
      { name: 'extra', kind: 'unknown', message: 'unknown' },
    ];
    const enriched = attachParamSources(issues, (issue) =>
      issue.name === 'ServiceName'
        ? { documentPath: '@frames/x.frame.json', pointer: '/scope/params/ServiceName', line: 3 }
        : undefined,
    );
    expect(enriched).toEqual([
      {
        name: 'ServiceName',
        kind: 'required_missing',
        message: 'missing',
        source: {
          documentPath: '@frames/x.frame.json',
          pointer: '/scope/params/ServiceName',
          line: 3,
        },
      },
      { name: 'extra', kind: 'unknown', message: 'unknown' },
    ]);
  });
});

describe('FrameParamError', () => {
  it('is detected by its type guard and carries the issues', () => {
    const error = new FrameParamError('services/{ServiceName}', [
      { name: 'ServiceName', kind: 'required_missing', message: 'missing' },
    ]);
    expect(FrameParamError.is(error)).toBe(true);
    expect(error.id).toBe('services/{ServiceName}');
    expect(error.issues).toHaveLength(1);
    expect(error.message).toContain('missing');
  });

  it('renders an issue source pointer in the message when present', () => {
    const error = new FrameParamError('services/{ServiceName}', [
      {
        name: 'Env',
        kind: 'required_missing',
        message: 'Required parameter "Env" is not set',
        source: {
          documentPath: '@frames/dash/index.frame.json',
          pointer: '/scope/params/Env',
          line: 4,
        },
      },
    ]);
    expect(error.message).toContain('at @frames/dash/index.frame.json:4 (/scope/params/Env)');
  });
});
