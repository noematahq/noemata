import { createHash } from 'node:crypto';
import path from 'node:path';
import type { CoordinatorValueWrite } from '../../shared/coordination/coordinator.ts';
import { InvalidCoordinatorValueKeyError } from './local_coordinator_errors.ts';
import { LOCAL_COORDINATION_INTERNAL, withLocalCoordinationDB } from './local_coordination_db.ts';

/** Durable values with hash-conditional writes in the local coordination database. */
export class LocalValues {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = path.resolve(directory);
  }

  async read(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>> {
    const normalized = keys.map((key) => this.normalize(key));
    if (keys.length === 0) {
      return new Map();
    }
    return withLocalCoordinationDB(this.directory, signal, (database) => {
      const read = database.prepare('SELECT value FROM coordinator_values WHERE key = ?');
      const result = new Map<string, string>();
      keys.forEach((key, index) => {
        const row = read.get(normalized[index]!) as { value: string } | undefined;
        if (row) {
          result.set(key, row.value);
        }
      });
      return result;
    });
  }

  async list(prefix: string, signal: AbortSignal | null): Promise<Map<string, string>> {
    return withLocalCoordinationDB(this.directory, signal, (database) => {
      const result = new Map<string, string>();
      // LIKE would interpret authored '%' and '_' characters as wildcards.
      const rows = database
        .prepare('SELECT key, value FROM coordinator_values WHERE substr(key, 1, length(?)) = ?')
        .iterate(prefix, prefix);
      for (const row of rows) {
        result.set(row.key as string, row.value as string);
      }
      return result;
    });
  }

  async compareAndSwap(
    writes: readonly CoordinatorValueWrite[],
    signal: AbortSignal | null,
  ): Promise<Set<string>> {
    const keys = writes.map(({ key }) => this.normalize(key));
    if (writes.length === 0) {
      return new Set();
    }
    return withLocalCoordinationDB(this.directory, signal, (database) => {
      const create = database.prepare(
        'INSERT INTO coordinator_values (key, value, hash) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
      );
      const update = database.prepare(
        'UPDATE coordinator_values SET value = ?, hash = ? WHERE key = ? AND hash = ?',
      );
      const landed = new Set<string>();
      writes.forEach((write, index) => {
        const hash = createHash('sha256').update(write.value, 'utf8').digest('hex');
        const result =
          write.expectedHash === null
            ? create.run(keys[index]!, write.value, hash)
            : update.run(write.value, hash, keys[index]!, write.expectedHash);
        if (result.changes !== 0) {
          landed.add(write.key);
        }
      });
      return landed;
    });
  }

  private normalize(key: string): string {
    const file = path.resolve(this.directory, key);
    const internal = path.join(this.directory, LOCAL_COORDINATION_INTERNAL);
    if (
      key === '' ||
      path.isAbsolute(key) ||
      !file.startsWith(`${this.directory}${path.sep}`) ||
      file === internal ||
      file.startsWith(`${internal}${path.sep}`)
    ) {
      throw new InvalidCoordinatorValueKeyError(key);
    }
    return path.relative(this.directory, file).split(path.sep).join('/');
  }
}
