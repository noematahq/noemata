import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { NOEMATA_DIR } from '@noemata/cwd/file_store/consts';
import type { AgentFileChange } from '@noemata/specs/api/agent/agent_events.ts';
import type { TurnFileVersionsResponse } from '@noemata/specs/api/agent/agent_specs.ts';
import { exists } from './agent_session_files.ts';
import { AgentSnapshotError } from './agent_snapshot_errors.ts';

const KINDS: Record<string, AgentFileChange['kind']> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
};

/**
 * Stores draft file snapshots as trees in `.data/agent/snapshots.git`, a bare
 * git repository. The project directory need not be a git repository.
 */
export class AgentSnapshots {
  readonly #projectDir: string;
  readonly #gitDir: string;
  /** Settles when the repository exists. */
  #created: Promise<void> | undefined;

  constructor(projectDir: string) {
    this.#projectDir = projectDir;
    this.#gitDir = join(projectDir, NOEMATA_DIR, 'agent', 'snapshots.git');
  }

  /**
   * Stores the files at `paths`, relative to the project directory, and returns
   * their tree ID. Paths without a file are omitted.
   */
  async snapshot(paths: readonly string[], signal: AbortSignal): Promise<string> {
    await (this.#created ??= this.#create(signal));
    // A snapshot has its own index, so concurrent snapshots do not share one.
    const index = join(this.#gitDir, `index-${randomUUID()}`);
    try {
      await this.#git(['update-index', '--add', '--remove', '-z', '--stdin'], signal, {
        index,
        input: paths.map((path) => `${path}\0`).join(''),
      });
      return (await this.#git(['write-tree'], signal, { index })).trim();
    } finally {
      await rm(index, { force: true });
    }
  }

  /** Returns the files that differ between two trees, ordered by path. */
  async changes(before: string, after: string, signal: AbortSignal): Promise<AgentFileChange[]> {
    if (before === after) {
      return [];
    }
    const output = await this.#git(
      ['diff-tree', '-r', '-z', '--no-renames', '--name-status', before, after],
      signal,
    );
    const fields = output.split('\0').filter(Boolean);
    const changes: AgentFileChange[] = [];
    for (let position = 0; position + 1 < fields.length; position += 2) {
      // A change of file type is shown as a modification.
      changes.push({
        path: fields[position + 1]!,
        kind: KINDS[fields[position]!] ?? 'modified',
      });
    }
    return changes;
  }

  /**
   * Returns the text of the file at `path` in two trees. A version is `null`
   * when its tree has no file at `path`.
   */
  async readVersions(
    before: string,
    after: string,
    path: string,
    signal: AbortSignal,
  ): Promise<TurnFileVersionsResponse> {
    const [beforeText, afterText] = await Promise.all([
      this.#read(before, path, signal),
      this.#read(after, path, signal),
    ]);
    return { before: beforeText, after: afterText };
  }

  /** Returns the text of the file at `path` in `tree`, or `null` when the tree has no such file. */
  async #read(tree: string, path: string, signal: AbortSignal): Promise<string | null> {
    const listed = await this.#git(
      ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', path],
      signal,
    );
    return listed === '' ? null : this.#git(['cat-file', 'blob', `${tree}:${path}`], signal);
  }

  async #create(signal: AbortSignal): Promise<void> {
    try {
      if (!(await exists(join(this.#gitDir, 'HEAD')))) {
        await this.#git(['init', '--quiet', '--bare', this.#gitDir], signal, { repository: false });
      }
    } catch (error) {
      this.#created = undefined;
      throw error;
    }
  }

  /**
   * Runs `git` in the project directory and returns its output. The command
   * ignores user and system configuration and inherited `GIT_*` variables.
   *
   * @throws {AgentSnapshotError} when `git` cannot start or exits with an error.
   */
  #git(
    args: readonly string[],
    signal: AbortSignal,
    options: { index?: string; input?: string; repository?: boolean } = {},
  ): Promise<string> {
    const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
    const env = {
      ...Object.fromEntries(inherited),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      ...(options.repository === false
        ? {}
        : { GIT_DIR: this.#gitDir, GIT_WORK_TREE: this.#projectDir }),
      ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
    };
    return new Promise((resolve, reject) => {
      const child = spawn('git', [...args], {
        cwd: this.#projectDir,
        env,
        signal,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      child.on('error', (error) =>
        reject(
          signal.aborted ? error : new AgentSnapshotError(args, error.message, { cause: error }),
        ),
      );
      child.on('close', (code) => {
        if (code === 0) {
          resolve(Buffer.concat(output).toString('utf8'));
        } else {
          const detail = Buffer.concat(errors).toString('utf8').trim() || `exit code ${code}`;
          reject(new AgentSnapshotError(args, detail));
        }
      });
      // `git` can exit before it has read its input.
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? '');
    });
  }
}
