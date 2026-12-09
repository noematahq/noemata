import type { ViewTableSpec, ViewTables } from '@noemata/sql/compile/view_spec.ts';

/**
 * A view's table specs by alias, built from `source`'s entries: `get` builds
 * a table's spec the first time it is read, and nothing else builds one.
 */
export class LazyTableSpecs<T> implements ViewTables {
  /** The view's tables by alias, in table order. */
  readonly #source: ReadonlyMap<string, T>;
  readonly #build: (alias: string, table: T) => ViewTableSpec;
  readonly #built = new Map<string, ViewTableSpec>();

  readonly declaring: (name: string) => readonly string[];

  constructor(
    source: ReadonlyMap<string, T>,
    build: (alias: string, table: T) => ViewTableSpec,
    declaring: (name: string) => readonly string[],
  ) {
    this.#source = source;
    this.#build = build;
    this.declaring = declaring;
  }

  get size(): number {
    return this.#source.size;
  }

  keys(): Iterable<string> {
    return this.#source.keys();
  }

  get(alias: string): ViewTableSpec | undefined {
    let spec = this.#built.get(alias);
    if (spec === undefined) {
      const table = this.#source.get(alias);
      if (table === undefined) {
        return undefined;
      }
      spec = this.#build(alias, table);
      this.#built.set(alias, spec);
    }
    return spec;
  }
}
