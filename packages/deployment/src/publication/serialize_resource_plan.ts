import type {
  PublicationResourcePlan,
  PublicationTablesPlan,
} from '@noemata/specs/api/deployment/publication_plans.ts';
import type {
  DeploymentResourcePlan,
  RetiringObject,
} from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { DeclaredTablesPlan } from '@noemata/clickhouse/shared/db/tables/table_plan.ts';
import {
  definesSchema,
  summarizeStep,
} from '@noemata/clickhouse/shared/db/resources/resource_steps.ts';

/** Converts executable resource steps to descriptions without serializing SQL templates or closures. */
export function serializeResourcePlan(
  plan: DeploymentResourcePlan,
  retiring: readonly RetiringObject[],
): PublicationResourcePlan {
  return {
    deployment: plan.context.deployment,
    tables: plan.tables.map(({ table, steps }) => ({
      table,
      steps: steps.map((step) => {
        const summary = summarizeStep(step);
        return {
          ...summary,
          resource: step.resource,
          grants: summary.grants.map((grant) => ({ ...grant })),
          phase:
            plan.async.has(step.resource) && !definesSchema(step)
              ? 'converge'
              : 'swap' in step
                ? 'activate'
                : 'install',
        };
      }),
    })),
    retiring: retiring.map((object) =>
      'rollup' in object
        ? { kind: 'rollup', table: object.rollup.table, name: object.rollup.name }
        : {
            kind: object.accelerator.kind,
            table: object.accelerator.table,
            name: object.accelerator.name,
          },
    ),
    refusals: plan.refusals.map(serializeRefusal),
    notices: plan.notices.map((notice) => ({ ...notice })),
    adoptions: plan.adoptions.map(serializeAdoption),
    releases: plan.releases.map(serializeRelease),
  };
}

/** Converts the comparison of `table` entries with the catalog to descriptions without SQL. */
export function serializeTablesPlan(plan: DeclaredTablesPlan): PublicationTablesPlan {
  return {
    refusals: plan.refusals.map(serializeRefusal),
    notices: plan.notices.map((notice) => ({ ...notice })),
    steps: plan.tables.flatMap(({ table, steps }) =>
      steps.map((step) => ({
        resource: step.resource,
        table,
        description: summarizeStep(step).description,
      })),
    ),
    adoptions: plan.adoptions.map(serializeAdoption),
    releases: plan.releases.map(serializeRelease),
  };
}

function serializeRefusal(refusal: {
  resource: string;
  table: string;
  reason: string;
}): PublicationResourcePlan['refusals'][number] {
  return { resource: refusal.resource, table: refusal.table, reason: refusal.reason };
}

function serializeAdoption({
  resource,
  table,
  replacedComment,
}: DeclaredTablesPlan['adoptions'][number]): PublicationResourcePlan['adoptions'][number] {
  return { resource, table, replaced_comment: replacedComment };
}

function serializeRelease(
  release: DeclaredTablesPlan['releases'][number],
): PublicationResourcePlan['releases'][number] {
  return { table: release.table, description: release.statement.description };
}
