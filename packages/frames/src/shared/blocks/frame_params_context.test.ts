import { describe, it, expect } from 'vitest';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { frameParamsContextExtend } from './frame_params_context.ts';

describe('frameParamsContextExtend', () => {
  it('maps each param to a read-only @expr/literal of its value', () => {
    expect(frameParamsContextExtend({ ServiceName: 'web', Env: 'prod' })).toEqual({
      ServiceName: expr('@expr/literal', 'web'),
      Env: expr('@expr/literal', 'prod'),
    });
  });

  it('returns an empty map for no params', () => {
    expect(frameParamsContextExtend({})).toEqual({});
  });
});
