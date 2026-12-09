import type { FileMutation, FileMutationResult, FileScope } from '@noemata/cwd/file_layer';
import type { File, FileRead } from '@noemata/cwd/file_system';
import {
  FileNotFoundError,
  StaleContentError,
  hashFileContents,
  textContents,
  withHash,
} from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { listAreaFiles, type AreaFileLayer } from '@noemata/cwd/file_store/area_layers';
import { ensureError } from '@noemata/std/error.ts';
import {
  areaScope,
  DEFAULT_FILE_STORE_AREAS,
  resolveFileStoreAreas,
  WORKFLOW_SCHEDULE_STATE_AREA,
  type WorkflowRetentionConfig,
} from '@noemata/cwd/file_store/areas';
import { journaled } from '../scheduler/scheduler_telemetry.ts';
import { workflowStateDirectory } from '../workflow_state_paths.ts';
import {
  InvalidWorkflowStateError,
  WorkflowAdmissionConflictError,
} from './workflow_store_errors.ts';
import {
  decodeWorkflowCurrent,
  decodeWorkflowSavedState,
  encodeWorkflowCurrent,
  encodeWorkflowSavedState,
} from './workflow_store_codec.ts';
import type {
  WorkflowAdmission,
  WorkflowCommit,
  WorkflowDeletionMark,
  WorkflowPosition,
  WorkflowSavedState,
  WorkflowStore,
  WorkflowStoreResult,
  WorkflowStateReference,
} from './workflow_store.ts';

const WRITE_BATCH_SIZE = 256;
/** Attempts when a deletion record races with a position write. */
const POSITION_WRITE_ATTEMPTS = 3;

/**
 * Batched current records and immutable payloads under the workflow-state
 * retention policy. Current records are the `schedule.json` files of the
 * `workflow_schedule_state` area, replaced by compare-and-swap on their hash.
 * Reads take current records by path. Listings take every current record with
 * its contents from one read of the area's layer. State payloads are read by
 * path and hash.
 */
export class FileWorkflowStore implements WorkflowStore {
  private readonly directory: LayeredWorkingDirectory;
  private readonly layers: readonly AreaFileLayer[];
  private readonly scope: FileScope;
  private readonly signal: AbortSignal;
  private readonly retentionMs: number;

  constructor(options: {
    /** The layers that serve the workflow areas, from `createAreaLayers`. */
    layers: readonly AreaFileLayer[];
    signal: AbortSignal;
    retention?: WorkflowRetentionConfig;
  }) {
    this.layers = options.layers;
    this.scope = areaScope(DEFAULT_FILE_STORE_AREAS, WORKFLOW_SCHEDULE_STATE_AREA);
    this.directory = new LayeredWorkingDirectory({
      layers: options.layers,
      scope: this.scope,
      contents: null,
      // No area layer announces changes, so no refresh starts without a caller.
      onRefreshError: () => {},
      signal: options.signal,
    });
    this.signal = options.signal;
    const area = resolveFileStoreAreas(options.retention).find(
      ({ id }) => id === 'workflow_state',
    )!;
    this.retentionMs =
      'expire_after' in area.retention ? area.retention.expire_after.days * 86400000 : Infinity;
  }

  private async readUnder(
    refs: readonly string[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    const output = await this.readCurrent(refs);
    return output.map((result, index) =>
      'error' in result && FileNotFoundError.is(result.error)
        ? {
            success: {
              workflowRef: refs[index]!,
              revision: null,
              lastAttempted: null,
              updatedAtMs: null,
              version: 1,
              state: null,
              continuing: false,
              deleted: null,
            },
          }
        : 'error' in result
          ? result
          : { success: this.retained(result.success) },
    );
  }

  private retained(position: WorkflowPosition): WorkflowPosition {
    if (position.updatedAtMs !== null && position.updatedAtMs <= Date.now() - this.retentionMs) {
      return { ...position, lastAttempted: null, state: null };
    }
    return position.state !== null && position.state.created_at_ms <= Date.now() - this.retentionMs
      ? { ...position, state: null }
      : position;
  }

  read(refs: readonly string[]): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    return journaled('read', refs.length, () => this.readUnder(refs));
  }

  load(
    positions: readonly WorkflowPosition[],
  ): Promise<Array<WorkflowStoreResult<WorkflowSavedState>>> {
    return journaled('load', positions.length, () => this.loadUnder(positions));
  }

  admit(
    admissions: readonly WorkflowAdmission[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    return journaled('admit', admissions.length, () => this.admitUnder(admissions));
  }

  commit(
    commits: readonly WorkflowCommit[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    return journaled('commit', commits.length, () => this.commitUnder(commits));
  }

  list(): Promise<WorkflowPosition[]> {
    return journaled('list', 0, () => this.listUnder());
  }

  markDeleted(
    marks: readonly WorkflowDeletionMark[],
  ): Promise<Array<WorkflowStoreResult<boolean>>> {
    return journaled('mark_deleted', marks.length, () => this.markDeletedUnder(marks));
  }

  /**
   * Lists each record with the contents and hash returned by the same read.
   * A record replaced during the listing appears in the version returned by
   * that read.
   */
  private async listUnder(): Promise<WorkflowPosition[]> {
    const files = await listAreaFiles(this.layers, this.scope, this.signal);
    return files.map((file) =>
      this.retained(decodeWorkflowCurrent(textContents(file.contents), file.path, file.hash)),
    );
  }

  private async markDeletedUnder(
    marks: readonly WorkflowDeletionMark[],
  ): Promise<Array<WorkflowStoreResult<boolean>>> {
    const output: Array<WorkflowStoreResult<boolean>> = marks.map(() => ({ success: false }));
    let pending = marks.map((_, index) => index);
    for (let attempt = 1; attempt <= POSITION_WRITE_ATTEMPTS && pending.length > 0; attempt += 1) {
      const read = await this.readUnder(pending.map((index) => marks[index]!.workflowRef));
      const writes = pending.flatMap((index, slot) => {
        const result = read[slot]!;
        if ('error' in result) {
          output[index] = result;
          return [];
        }
        if (result.success.revision === null) {
          return [];
        }
        const { revision, title } = marks[index]!;
        return [{ index, position: { ...result.success, deleted: { revision, title } } }];
      });
      const written = await this.replace(
        writes.map(({ position }) => ({ success: position })),
        writes.map(() => this.signal),
      );
      pending = writes.flatMap(({ index }, slot) => {
        const result = written[slot]!;
        output[index] = 'error' in result ? result : { success: true };
        return 'error' in result && WorkflowAdmissionConflictError.is(result.error) ? [index] : [];
      });
    }
    return output;
  }

  /**
   * Reads all entries in one call and reports each entry's failure in its
   * result. If the whole call fails, the same error is returned for every
   * entry.
   */
  private async readEach(entries: readonly FileRead[]): Promise<WorkflowStoreResult<File>[]> {
    try {
      const results = await this.directory.contents.readEach(entries, this.signal);
      return results.map((result) => ('file' in result ? { success: result.file } : result));
    } catch (error) {
      const failure = { error: ensureError(error) };
      return entries.map(() => failure);
    }
  }

  private async readCurrent(
    refs: readonly string[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    const files = await this.readEach(refs.map((ref) => ({ path: currentPath(ref), hash: null })));
    return refs.map((ref, index) =>
      attempt(() => {
        const result = files[index]!;
        if ('error' in result) {
          throw FileNotFoundError.is(result.error)
            ? new FileNotFoundError(currentPath(ref))
            : result.error;
        }
        const file = result.success;
        const position = decodeWorkflowCurrent(textContents(file.contents), file.path, file.hash);
        if (position.workflowRef !== ref) {
          throw new InvalidWorkflowStateError(file.path, `Expected workflow ${ref}`);
        }
        return position;
      }),
    );
  }

  private async loadUnder(
    positions: readonly WorkflowPosition[],
  ): Promise<Array<WorkflowStoreResult<WorkflowSavedState>>> {
    const pending = positions.flatMap((position, index) => {
      const state = position.state;
      return state === null
        ? []
        : [
            {
              index,
              path: statePayloadPath(position.workflowRef, state),
              hash: state.content_hash,
            },
          ];
    });
    const output: Array<WorkflowStoreResult<WorkflowSavedState>> = positions.map(() => ({
      success: { state: null, continuation: null, catchUpFrom: null },
    }));
    const results = await this.readEach(pending.map(({ path, hash }) => ({ path, hash })));
    pending.forEach(({ index }, slot) => {
      output[index] = attempt(() => {
        const result = results[slot]!;
        if ('error' in result) {
          throw result.error;
        }
        const file = result.success;
        if (!('binary' in file.contents)) {
          throw new InvalidWorkflowStateError(file.path, 'Expected a binary state payload');
        }
        return decodeWorkflowSavedState(new TextDecoder().decode(file.contents.binary), file.path);
      });
    });
    return output;
  }

  private async admitUnder(
    admissions: readonly WorkflowAdmission[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    const seen = new Set<string>();
    return this.replace(
      admissions.map(({ position, occurrence, version }) => {
        if (
          seen.has(position.workflowRef) ||
          !Number.isFinite(Date.parse(occurrence)) ||
          (position.lastAttempted !== null &&
            (position.continuing
              ? occurrence < position.lastAttempted
              : occurrence <= position.lastAttempted))
        ) {
          return { error: new WorkflowAdmissionConflictError(position.workflowRef) };
        }
        seen.add(position.workflowRef);
        return {
          success: {
            ...position,
            lastAttempted: occurrence,
            updatedAtMs: Date.now(),
            version,
            state: version === position.version ? position.state : null,
            // Admission consumes the continuation before a slice starts.
            continuing: false,
            deleted: null,
          },
        };
      }),
      admissions.map(() => this.signal),
    );
  }

  private async commitUnder(
    commits: readonly WorkflowCommit[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    if (new Set(commits.map(({ position }) => position.workflowRef)).size !== commits.length) {
      throw new RangeError('A publication batch must contain distinct workflows');
    }
    const active = commits.filter(({ signal }) => !signal.aborted);
    if (active.length !== commits.length) {
      const results = await this.commit(active);
      return commits.map((commit) => {
        const index = active.indexOf(commit);
        return index < 0 ? { error: ensureError(commit.signal.reason) } : results[index]!;
      });
    }
    const createdAtMs = Date.now();
    const payloads = commits.map(({ position, state, continuation, catchUpFrom }) => {
      const contents = { binary: encodeWorkflowSavedState({ state, continuation, catchUpFrom }) };
      const reference = {
        created_at_ms: createdAtMs,
        content_hash: hashFileContents(contents),
        byte_length: contents.binary.byteLength,
      };
      return {
        reference,
        write: withHash({
          path: statePayloadPath(position.workflowRef, reference),
          contents,
          condition: { always: {} },
        }),
      };
    });
    const results = await this.mutate(payloads.map(({ write }) => ({ write })));
    // Publication follows the payload write; a crash between them leaves only an orphan.
    return this.replaceCommitted(
      commits,
      commits.map(({ position, signal, continuation }, index) => {
        if (signal.aborted) {
          return { error: ensureError(signal.reason) };
        }
        const result = results[index]!;
        return 'error' in result
          ? result
          : {
              success: {
                ...position,
                updatedAtMs: Date.now(),
                state: payloads[index]!.reference,
                continuing: continuation !== null,
              },
            };
      }),
    );
  }

  /** Retries a state commit only when the admission changed solely by adding a deletion record. */
  private async replaceCommitted(
    commits: readonly WorkflowCommit[],
    positions: readonly WorkflowStoreResult<WorkflowPosition>[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    const output = await this.replace(
      positions,
      commits.map(({ signal }) => signal),
    );
    let pending = commits.flatMap(({ position }, index) => {
      const result = output[index]!;
      return position.deleted === null &&
        'error' in result &&
        WorkflowAdmissionConflictError.is(result.error)
        ? [index]
        : [];
    });
    for (let attempt = 1; attempt < POSITION_WRITE_ATTEMPTS && pending.length > 0; attempt += 1) {
      const current = await this.readCurrent(
        pending.map((index) => commits[index]!.position.workflowRef),
      );
      const retries = pending.flatMap((index, slot) => {
        const latest = current[slot]!;
        const proposed = positions[index]!;
        if ('error' in latest || 'error' in proposed || latest.success.deleted === null) {
          return [];
        }
        const withoutDeletion = encodeWorkflowCurrent({ ...latest.success, deleted: null });
        if (hashFileContents({ string: withoutDeletion }) !== commits[index]!.position.revision) {
          return [];
        }
        return [
          {
            index,
            position: {
              ...proposed.success,
              revision: latest.success.revision,
              deleted: latest.success.deleted,
            },
          },
        ];
      });
      const written = await this.replace(
        retries.map(({ position }) => ({ success: position })),
        retries.map(({ index }) => commits[index]!.signal),
      );
      pending = retries.flatMap(({ index }, slot) => {
        const result = written[slot]!;
        output[index] = result;
        return 'error' in result && WorkflowAdmissionConflictError.is(result.error) ? [index] : [];
      });
    }
    return output;
  }

  private async replace(
    positions: readonly WorkflowStoreResult<WorkflowPosition>[],
    signals: readonly AbortSignal[],
  ): Promise<Array<WorkflowStoreResult<WorkflowPosition>>> {
    const pending = positions.flatMap((result, index) => {
      if (signals[index]!.aborted || 'error' in result) {
        return [];
      }
      const position = result.success;
      return [
        {
          index,
          position,
          write: withHash({
            path: currentPath(position.workflowRef),
            contents: { string: encodeWorkflowCurrent(position) },
            condition:
              position.revision === null
                ? ({ ifAbsent: {} } as const)
                : { ifMatch: position.revision },
          }),
        },
      ];
    });
    const outcomes = await this.mutate(pending.map(({ write }) => ({ write })));
    const output = positions.map((result, index) =>
      signals[index]!.aborted ? { error: ensureError(signals[index]!.reason) } : result,
    );
    pending.forEach(({ index, position, write }, slot) => {
      const outcome = outcomes[slot]!;
      output[index] =
        'success' in outcome
          ? { success: { ...position, revision: write.hash } }
          : StaleContentError.is(outcome.error)
            ? { error: new WorkflowAdmissionConflictError(position.workflowRef) }
            : { error: outcome.error };
    });
    return output;
  }

  /** Splits mutations into batches and applies each batch to storage. */
  private async mutate(mutations: readonly FileMutation[]): Promise<FileMutationResult[]> {
    this.signal.throwIfAborted();
    const batches: FileMutation[][] = [];
    for (let index = 0; index < mutations.length; index += WRITE_BATCH_SIZE) {
      batches.push(mutations.slice(index, index + WRITE_BATCH_SIZE));
    }
    const results: FileMutationResult[] = [];
    for (const batch of batches) {
      results.push(...(await this.directory.mutate(batch, this.signal)));
    }
    return results;
  }
}

function currentPath(ref: string): string {
  return `${workflowStateDirectory(ref)}/schedule.json`;
}

function statePayloadPath(ref: string, payload: WorkflowStateReference): string {
  return `${workflowStateDirectory(ref)}/state-${payload.created_at_ms}-${payload.content_hash}.bin`;
}

function attempt<T>(fn: () => T): WorkflowStoreResult<T> {
  try {
    return { success: fn() };
  } catch (error) {
    return { error: ensureError(error) };
  }
}
