import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { planStoredRevisionResources } from './publication_resources.ts';
import type { ResourceInstallLock } from './resource_install_lock.ts';
import type {
  ClickHouseResourceInstaller,
  DeploymentResourcePlan,
  RetiringObject,
  TableResourcePlan,
} from './resource_installer.ts';

/** Resources retired from the head revision and steps to drop expired objects. */
export interface PrunePlan {
  /** The head revision the prune planned against. */
  revision: string;
  /** The head revision's resource plan. */
  head: DeploymentResourcePlan;
  retiring: RetiringObject[];
  drops: TableResourcePlan[];
}

export interface PruneResourcesOptions {
  installer: ClickHouseResourceInstaller;
  /** The deployment's installation lock, which publications also take. */
  lock: ResourceInstallLock;
  history: DeploymentHistory;
  /** Checks the credentials that the head revision's secret declarations select. */
  credentials: CredentialClient | null;
  /** Plans and checks grants without taking the lock or changing resources. */
  dryRun: boolean;
  /** Receives the plan before any statement runs. */
  onPlan(plan: PrunePlan): void;
  signal: AbortSignal;
}

/** Returns whether `plan` has no retirements or drop steps. */
export function isEmptyPrune(plan: PrunePlan): boolean {
  return plan.retiring.length === 0 && plan.drops.every((table) => table.steps.length === 0);
}

/**
 * Retires resources that the head revision no longer declares and drops
 * retired objects whose retention has passed. Reads the head and plans under
 * the installation lock so a concurrent publication cannot invalidate the
 * plan. Checks every planned grant before running any statement.
 */
export async function pruneResources(options: PruneResourcesOptions): Promise<PrunePlan> {
  const { installer, signal } = options;
  if (options.dryRun) {
    const plan = await planPrune(options, signal);
    if (!isEmptyPrune(plan)) {
      await installer.assertGrants(grantedPlan(plan), signal);
    }
    return plan;
  }
  const tenure = await options.lock.acquire(signal);
  try {
    const held = AbortSignal.any([signal, tenure.signal]);
    const plan = await planPrune(options, held);
    if (!isEmptyPrune(plan)) {
      await installer.assertGrants(grantedPlan(plan), held);
      await installer.retire(plan.head, plan.retiring, held);
      await installer.prune(plan.drops, held);
    }
    return plan;
  } finally {
    await tenure.release();
  }
}

/** Plans a prune of the current head and passes the plan to `onPlan`. */
async function planPrune(options: PruneResourcesOptions, signal: AbortSignal): Promise<PrunePlan> {
  const { installer, history } = options;
  const revision = await history.headID(signal);
  if (revision === null) {
    throw new DeploymentNotInitializedError();
  }
  const head = await planStoredRevisionResources(
    installer,
    history,
    revision,
    options.credentials,
    signal,
  );
  const [retiring, drops] = await Promise.all([
    installer.retiring(head, signal),
    installer.planPrune(head, signal),
  ]);
  const plan = { revision, head, retiring, drops };
  options.onPlan(plan);
  return plan;
}

/** Replaces installation steps with drop steps for the grant check. */
function grantedPlan(plan: PrunePlan): DeploymentResourcePlan {
  return { ...plan.head, tables: plan.drops, releases: [] };
}
