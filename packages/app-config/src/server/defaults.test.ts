import { expect, it } from 'vitest';
import { defaultAppSingleTenantConfig } from './defaults.ts';

it('defaults deployment scheduling to disabled', () => {
  expect(defaultAppSingleTenantConfig.workflows.enabled).toBe(false);
});
