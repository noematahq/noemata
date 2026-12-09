import { Watcher, type WatchEvent } from '@noemata/watcher/watcher';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import { NOEMATA_DIR } from '../../shared/file_store/file_store_consts.ts';
import type { PathChangeSource } from '../../shared/file_layer/path_change_source.ts';

/** Quiet time in ms before a burst of changes fires one batch. */
const DEBOUNCE_MS = 100;

/** Machine-local files under {@link NOEMATA_DIR} are not workspace changes. */
const WORKSPACE_EXCLUDE = [NOEMATA_DIR];

/** Emits batches of forward-slashed workspace paths changed under `cwd`. */
export class WorkingDirectoryWatcher implements PathChangeSource {
  private listeners: ((paths: readonly string[]) => void)[] = [];
  private readonly cwd: string;
  private watcher: Watcher | undefined;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  async start(): Promise<void> {
    this.watcher = new Watcher(this.cwd, (events) => this.dispatch(events), {
      debounceMs: DEBOUNCE_MS,
      exclude: WORKSPACE_EXCLUDE,
    });
    await this.watcher.start();
  }

  private dispatch(events: WatchEvent[]): void {
    const paths = [...new Set(events.map((event) => event.relativePath))];
    this.listeners.forEach((listener) => listener(paths));
  }

  async dispose(): Promise<void> {
    await this.watcher?.close();
    this.watcher = undefined;
  }

  subscribe(listener: (paths: readonly string[]) => void): Unsubscribe {
    this.listeners.push(listener);
    return () => {
      this.listeners.splice(this.listeners.indexOf(listener), 1);
    };
  }
}
