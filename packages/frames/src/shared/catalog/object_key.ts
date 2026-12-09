/** An object declared in a workspace file and the hash of its materialized definition. */
export interface KeyedObject {
  /** `<workspace path>#<name>`, or the workspace path of a secret declaration. */
  ref: string;
  path: string;
  name: string;
  /** Hash of the materialized definition. Matching keys mean the revisions define the same object. */
  key: string;
  /**
   * Returns the materialized definition that {@link key} identifies. A host
   * view appears as the parsed JSON its hash covers.
   */
  definition(): unknown;
}

export interface KeyedObjectListing {
  /** The keyed objects, sorted by ref. */
  entries: KeyedObject[];
  /** Resolution errors by file path. Objects from a file with errors are omitted. */
  errors: Map<string, Error[]>;
}
