import type { DeploymentHistory } from '../deployment/deployment_history.ts';
import type { DeploymentPlan } from '../deployment/deployment_plan.ts';
import type { File, FileRead } from '../file_system/file.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import {
  PUBLISHED_FILES,
  type FileLayer,
  type FileLayerListing,
  type FileScope,
} from './file_layer.ts';
import { readWithListing } from './read_current.ts';

/** The captured files of an unpublished revision, with retained contents read by hash from history. */
export class PlannedDeploymentLayer implements FileLayer {
  readonly id = 'planned_deployment';
  readonly serves = PUBLISHED_FILES;
  private readonly plan: DeploymentPlan;
  private readonly history: Pick<DeploymentHistory, 'read'>;
  private readonly changed: ReadonlyMap<string, File>;

  constructor(plan: DeploymentPlan, history: Pick<DeploymentHistory, 'read'>) {
    this.plan = plan;
    this.history = history;
    this.changed = new Map(plan.changed().map((file) => [file.path, file]));
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<FileLayerListing | 'unchanged'> {
    signal.throwIfAborted();
    const token = this.plan.revision.id;
    if (known === token) {
      return 'unchanged';
    }
    const matches = createPathMatcher(scope);
    return {
      token,
      tree: {
        entries: new Map(
          this.plan
            .tree()
            .filter(({ path }) => matches(path))
            .map((entry) => [entry.path, entry]),
        ),
      },
    };
  }

  read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return readWithListing(
      this,
      async (addressed, signal) => {
        const captured = addressed.map(({ path, hash }) => {
          const file = this.changed.get(path);
          return file?.hash === hash ? file : null;
        });
        const retained = addressed.filter((_entry, index) => captured[index] === null);
        const stored = retained.length === 0 ? [] : await this.history.read(retained, signal);
        let index = 0;
        return captured.map((file) => (file === null ? stored[index++]! : { file }));
      },
      entries,
      signal,
    );
  }
}
