import { describe, expect, test } from 'vitest';
import { blockedReasonOf } from './publish_blocked_reason.ts';
import type { PublishIssue, PublishValidation } from './publish_types.ts';

const warning: PublishIssue = {
  target: 'svc',
  path: '@frames/svc/index.page.json',
  severity: 'warning',
  message: 'Column has no format',
  pointer: null,
  state: null,
};
const error: PublishIssue = { ...warning, severity: 'error', message: 'Unknown template' };
const checked = (...issues: PublishIssue[]): PublishValidation => ({ checked: { issues } });
const idle: PublishValidation = { idle: {} };

describe('blockedReasonOf', () => {
  test('names the first thing that blocks publishing, in order of precedence', () => {
    expect({
      conflicts: blockedReasonOf(2, checked(error), idle),
      oneConflict: blockedReasonOf(1, checked(), idle),
      checking: blockedReasonOf(0, checked(error), { checking: { progress: null } }),
      notValidated: blockedReasonOf(0, idle, checked()),
      couldNotValidate: blockedReasonOf(0, { failed: { message: 'Unavailable' } }, idle),
      errorsOfBoth: blockedReasonOf(0, checked(error, warning), checked(error)),
      oneError: blockedReasonOf(0, checked(), checked(error)),
      ready: blockedReasonOf(0, checked(warning), idle),
    }).toEqual({
      conflicts: 'Resolve 2 conflicts first',
      oneConflict: 'Resolve the conflict first',
      checking: 'Checking your changes…',
      notValidated: null,
      couldNotValidate: null,
      errorsOfBoth: 'Fix 2 errors first',
      oneError: 'Fix the error first',
      ready: null,
    });
  });
});
