import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

/** Text that replaces `anchor` in a production source of the benchmark process. */
export interface SourceInsertion {
  /** The source path relative to the repository root. */
  readonly path: string;
  readonly anchor: string;
  readonly replacement: string;
}

/**
 * Registers a load hook that replaces each anchor once in the source returned
 * by the preceding hook.
 */
export function registerSourceInsertions(insertions: readonly SourceInsertion[]): void {
  const modules = Map.groupBy(
    insertions,
    (insertion) => new URL(`../../../../../../${insertion.path}`, import.meta.url).href,
  );
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      const module = modules.get(url);
      if (module === undefined) {
        return result;
      }
      let source = String(result.source);
      for (const insertion of module) {
        assert.equal(
          source.split(insertion.anchor).length,
          2,
          `${insertion.path}: expected one occurrence of the anchor`,
        );
        source = source.replace(insertion.anchor, () => insertion.replacement);
      }
      return { ...result, format: 'module-typescript', source };
    },
  });
}
