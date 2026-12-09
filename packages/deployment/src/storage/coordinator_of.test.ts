import { expect, it } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { sharedDeploymentCoordinator } from './coordinator_of.ts';

it('exposes shared coordination only for remote deployments, including disk drafts', () => {
  const coordinator = temporaryLocalCoordinator();
  expect(sharedDeploymentCoordinator({ local: {} }, coordinator)).toBeNull();
  expect(sharedDeploymentCoordinator({ remote: {} }, coordinator)).toBe(coordinator);
  expect(sharedDeploymentCoordinator({ remote: { disk: true } }, coordinator)).toBe(coordinator);
});
