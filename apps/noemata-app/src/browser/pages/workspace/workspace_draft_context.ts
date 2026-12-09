import { createContext } from 'react';
import type {
  DraftPathDTO,
  DraftStatusResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { CommandRunView } from '../../commands/run/command_run.ts';
import type {
  ConflictSide,
  PublishIssue,
  PublishPhase,
  PublishPlanned,
  PublishObjects,
  PublishValidation,
} from './publish_types.ts';

/**
 * The user's draft, its validations, and its publication plan, shared by the
 * workspace pages, the editor panel, and the top bar.
 */
export interface WorkspaceDraftContextValue {
  /** The draft compared with the latest revision, or `null` before the first status response. */
  status: DraftStatusResponse | null;
  /** Static findings for the draft's frames. Publishing requires this validation to finish without errors. */
  schema: PublishValidation;
  /** Findings from rendering frames against live data, when requested. */
  online: PublishValidation;
  /** The workflows, resources, connectors, and secrets the publication changes. */
  objects: PublishPlanned<PublishObjects>;
  phase: PublishPhase;
  /** The findings of both validations for the current draft. */
  issues: readonly PublishIssue[];
  /** The draft's changes and conflicts by path. */
  entries: ReadonlyMap<string, DraftPathDTO>;
  /** The side being written for each path whose resolution or discard is running. A discard writes `theirs`. */
  resolving: ReadonlyMap<string, ConflictSide>;
  /**
   * Reads the publication plan for each draft status while at least one caller
   * watches it. Returns the function that stops watching.
   */
  watchPlan(): () => void;
  /** Starts the schema validation. */
  checkSchema(): void;
  /** Starts the online validation. */
  checkOnline(): void;
  /** Stops a user-started schema validation, or is `null` when none is running. */
  cancelSchema: (() => void) | null;
  /** Stops a user-started online validation, or is `null` when none is running. */
  cancelOnline: (() => void) | null;
  /**
   * Runs `publish` on the draft with the revision message, which may be empty.
   * The page shows its questions in {@link run}.
   */
  publish(message: string, bumpRequiredVersion: boolean): void;
  /** The publish run shown in the command flyout, or `null` when the flyout is closed. */
  run: CommandRunView | null;
  /** Closes the flyout; a run that is still asking or committing stops. */
  closeRun(): void;
  /** Writes the selected side of each path. Discarding a change takes `theirs`. */
  resolve(paths: readonly string[], side: ConflictSide): Promise<void>;
}

export const WorkspaceDraftContext = createContext<WorkspaceDraftContextValue | null>(null);
