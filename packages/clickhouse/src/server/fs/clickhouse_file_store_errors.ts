/**
 * A `version` op (republishing an existing blob under a new version row)
 * targeting a path inside an expiring area. Expiring areas hold unversioned
 * `.shared` state whose blob and version rows expire on their own write
 * times; a republished version row would outlive the blob it names.
 */
export class VersionInExpiringAreaError extends Error {
  readonly path: string;

  constructor(path: string, area: string) {
    super(`"${path}" belongs to the expiring area "${area}", which holds no versioned content`);
    this.name = 'VersionInExpiringAreaError';
    this.path = path;
  }

  static is(value: unknown): value is VersionInExpiringAreaError {
    return value instanceof VersionInExpiringAreaError;
  }
}

/**
 * A write, delete, or version operation targets a declared-area path in a
 * namespace other than `shared`.
 */
export class AreaOutsideSharedNamespaceError extends Error {
  readonly path: string;

  constructor(path: string, area: string, namespace: string) {
    super(
      `"${path}" belongs to the area "${area}", which holds only the "shared" namespace, not "${namespace}"`,
    );
    this.name = 'AreaOutsideSharedNamespaceError';
    this.path = path;
  }

  static is(value: unknown): value is AreaOutsideSharedNamespaceError {
    return value instanceof AreaOutsideSharedNamespaceError;
  }
}
