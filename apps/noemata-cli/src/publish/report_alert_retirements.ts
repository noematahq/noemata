import * as clack from '@clack/prompts';
import type { WorkflowDeletionRecords } from '@noemata/deployment/publication/publish_deployment.ts';
import type {
  PublicationAlertRetirement,
  PublicationWorkflowPlan,
} from '@noemata/specs/api/deployment/publication_plans.ts';

const REASONS: Record<PublicationAlertRetirement['reason'], string> = {
  version: 'its version changed',
  disabled: 'it is disabled',
  deleted: 'it is deleted',
};

/**
 * Reports the open alerts each workflow change retires, the alerts that stay
 * firing because their state has no retirement context, and deletions that
 * could not be recorded.
 */
export function reportAlertRetirements(
  workflows: PublicationWorkflowPlan | null,
  deletions: WorkflowDeletionRecords | null,
  options: { dryRun: boolean },
): void {
  for (const change of workflows?.changes ?? []) {
    const { retires } = change;
    if (retires === null) {
      continue;
    }
    if (retires.firing > 0) {
      clack.log.info(
        `${options.dryRun ? 'Would retire' : 'Retires'} ${alerts(retires.firing)} of ${change.title} (${change.ref}) because ${REASONS[retires.reason]}.`,
      );
    }
    if (retires.left_open > 0) {
      clack.log.warn(
        `${alerts(retires.left_open)} of ${change.title} (${change.ref}) ${retires.left_open === 1 ? 'stays' : 'stay'} firing: the workflow has not run on this Noemata version since ${retires.left_open === 1 ? 'it' : 'they'} fired.`,
      );
    }
  }
  for (const { ref, error } of deletions?.failed ?? []) {
    clack.log.warn(
      `Could not record the deletion of ${ref}, so its open alerts stay firing: ${error.message}`,
    );
  }
}

function alerts(count: number): string {
  return count === 1 ? '1 open alert' : `${count} open alerts`;
}
