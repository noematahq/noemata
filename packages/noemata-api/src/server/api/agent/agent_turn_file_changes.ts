import { writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
  AgentFileChange,
  AgentFileChangesEvent,
} from '@noemata/specs/api/agent/agent_events.ts';
import type { TurnFileVersionsResponse } from '@noemata/specs/api/agent/agent_specs.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { agentTurnFiles, readOptionalFile, type AgentTurnFiles } from './agent_session_files.ts';
import { AgentSnapshots } from './agent_snapshots.ts';

/** The snapshot trees of an ended turn and the files that differ between them. */
interface TurnSnapshots {
  before: string;
  after: string;
  files: AgentFileChange[];
}

/**
 * Snapshots the draft's files at the start and after the end of each agent
 * turn, and reports the files that differ between the two snapshots.
 */
export class AgentTurnFileChanges {
  readonly #logger: Logger;
  readonly #draftPaths: (signal: AbortSignal) => Promise<string[]>;
  readonly #snapshots: AgentSnapshots;
  /** Aborts snapshots and comparisons when the server closes. */
  readonly #lifetime = new AbortController();
  /** The snapshots of ended turns, by events file. `null` for a turn without a start snapshot. */
  readonly #ended = new Map<string, Promise<TurnSnapshots | null>>();

  /** @param options.draftPaths Lists draft file paths relative to `projectDir`. */
  constructor(options: {
    projectDir: string;
    logger: Logger;
    draftPaths: (signal: AbortSignal) => Promise<string[]>;
  }) {
    this.#logger = options.logger;
    this.#draftPaths = options.draftPaths;
    this.#snapshots = new AgentSnapshots(options.projectDir);
  }

  close(): void {
    this.#lifetime.abort();
  }

  /**
   * Stores the draft's files for the start of a turn and returns the ID of
   * their snapshot tree. Returns `null` when the snapshot fails; the turn
   * still runs and reports no file changes.
   */
  async snapshotStart(): Promise<string | null> {
    try {
      return await this.#snapshotDraft();
    } catch (error) {
      if (!this.#lifetime.signal.aborted) {
        this.#logger.error('The draft snapshot at the start of an agent turn failed', { error });
      }
      return null;
    }
  }

  /**
   * Records the start tree of a turn. The write is synchronous because a
   * claimed turn without a process reads as ended.
   */
  recordStart(turn: AgentTurnFiles, tree: string | null): void {
    if (tree !== null) {
      writeFileSync(turn.before, tree);
    }
  }

  /** Records the draft's files after a turn ended, before later edits change the draft. */
  recordEnd(turn: AgentTurnFiles): void {
    this.#endedTurn(turn).catch((error: unknown) => {
      if (!this.#lifetime.signal.aborted) {
        this.#logger.error('The draft snapshot at the end of an agent turn failed', { error });
      }
    });
  }

  /**
   * Returns the draft files that differ between an ended turn's start and end
   * snapshots, or `null` when no files differ or the start snapshot is missing.
   */
  async changes(turn: AgentTurnFiles): Promise<AgentFileChangesEvent | null> {
    const snapshots = await this.#endedTurn(turn);
    return snapshots === null || snapshots.files.length === 0
      ? null
      : { file_changes: { turn: turn.index, files: snapshots.files } };
  }

  /**
   * Returns the text of a draft file at the start and at the end of an ended
   * turn, or `null` when the turn has no start snapshot.
   */
  async versions(
    turn: AgentTurnFiles,
    path: string,
    signal: AbortSignal,
  ): Promise<TurnFileVersionsResponse | null> {
    const snapshots = await this.#endedTurn(turn);
    return snapshots === null
      ? null
      : this.#snapshots.readVersions(snapshots.before, snapshots.after, path, signal);
  }

  /** Drops the cached snapshots of a deleted session's turns. */
  forgetSession(sessionDir: string): void {
    for (const eventsFile of this.#ended.keys()) {
      if (dirname(eventsFile) === sessionDir) {
        this.#ended.delete(eventsFile);
      }
    }
  }

  /** Stores the draft's files and returns the ID of their snapshot tree. */
  async #snapshotDraft(): Promise<string> {
    const { signal } = this.#lifetime;
    return this.#snapshots.snapshot(await this.#draftPaths(signal), signal);
  }

  #endedTurn(turn: AgentTurnFiles): Promise<TurnSnapshots | null> {
    const known = this.#ended.get(turn.events);
    if (known !== undefined) {
      return known;
    }
    const read = async (): Promise<TurnSnapshots | null> => {
      const before = await readOptionalFile(turn.before);
      if (before === null) {
        return null;
      }
      const after = await this.#endTree(turn);
      const files = await this.#snapshots.changes(before, after, this.#lifetime.signal);
      return { before, after, files };
    };
    const snapshots = read();
    this.#ended.set(turn.events, snapshots);
    // A failed read is retried by the next call.
    snapshots.catch(() => this.#ended.delete(turn.events));
    return snapshots;
  }

  /**
   * Returns the ended turn's recorded end tree. If none is recorded, uses the
   * next turn's start tree, or snapshots the draft now and records the tree.
   */
  async #endTree(turn: AgentTurnFiles): Promise<string> {
    const next = agentTurnFiles(dirname(turn.events), turn.index + 1);
    const [recorded, nextStart] = await Promise.all([
      readOptionalFile(turn.after),
      readOptionalFile(next.before),
    ]);
    const known = recorded ?? nextStart;
    if (known !== null) {
      return known;
    }
    const tree = await this.#snapshotDraft();
    await writeFile(turn.after, tree);
    return tree;
  }
}
