import fsp from 'node:fs/promises';
import type { ContributeStore } from './context.ts';

/**
 * Reads file contents on first access and caches them. `update()` and `seed()`
 * replace the cached content.
 */
export class InMemoryContributeStore implements ContributeStore {
  private readonly cache = new Map<string, string | null>();

  seed(filePath: string, content: string | null): void {
    this.cache.set(filePath, content);
  }

  update(filePath: string, content: string | null): void {
    this.cache.set(filePath, content);
  }

  async readFile(filePath: string): Promise<string | null> {
    if (this.cache.has(filePath)) {
      return this.cache.get(filePath) ?? null;
    }
    try {
      const content = await fsp.readFile(filePath, 'utf-8');
      this.cache.set(filePath, content);
      return content;
    } catch {
      this.cache.set(filePath, null);
      return null;
    }
  }
}
