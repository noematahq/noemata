import type { File } from '@noemata/cwd/file_system';
import { UpgradeError } from './upgrade_errors.ts';
import { editAuthoredJSON, isObject } from './helpers/authored_json.ts';

/** Refuses legacy layouts whose conversion would change durable workflow identities. */
export function assertUpgradeableLayouts(files: readonly File[]): void {
  for (const file of files) {
    if (file.path.startsWith('@frames/@noemata/integration-docker/')) {
      throw new UpgradeError(
        `${file.path}: this Docker pack predates the docker integration ID. Moving it to @frames/docker changes workflow refs. Pause the deployment's schedulers and migrate the pack's references and workflow state before upgrading; the command cannot perform that state move. See https://noemata.sh/docs/workspace/upgrading/#workflow-identity-changes`,
      );
    }
    if (file.path.endsWith('.frame.json') || file.path.endsWith('.frame.overrides.json')) {
      editAuthoredJSON(file, (value) => {
        if (
          isObject(value) &&
          isObject(value.workflows) &&
          Object.keys(value.workflows).length > 0
        ) {
          throw new UpgradeError(
            `${file.path}: inline workflows require a workflow-state migration to a .workflows.json file. Pause the deployment's schedulers and migrate schedule, payload and alert state before upgrading; the command cannot perform that state move. See https://noemata.sh/docs/workspace/upgrading/#workflow-identity-changes`,
          );
        }
      });
    }
  }
}
