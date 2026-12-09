/**
 * A frame link is missing values for one or more of the `{Name}`
 * placeholders in its target id (e.g. `to: { name: 'service/{ServiceName}' }`
 * with no `ServiceName` param). Purely structural: raised at render time by
 * the link reducer and surfaced as a node error. The offline validator
 * reports the same condition with a source pointer.
 */
export class FrameLinkParamError extends Error {
  readonly target: string;
  readonly missing: readonly string[];

  constructor(target: string, missing: readonly string[]) {
    const names = missing.map((name) => `"${name}"`).join(', ');
    const noun = missing.length === 1 ? 'a value' : 'values';
    super(`Frame link "${target}" is missing ${noun} for ${names}`);
    this.name = 'FrameLinkParamError';
    this.target = target;
    this.missing = missing;
  }

  static is(value: unknown): value is FrameLinkParamError {
    return value instanceof FrameLinkParamError;
  }
}

/**
 * A `ref` link whose value is not an entry ref, `<workspace path>#<name>`.
 * Raised at render time by the link reducer and surfaced as a node error.
 */
export class LinkRefError extends Error {
  readonly ref: string;

  constructor(ref: string) {
    super(`Link ref "${ref}" is not an entry ref. Use <workspace path>#<name>.`);
    this.name = 'LinkRefError';
    this.ref = ref;
  }

  static is(value: unknown): value is LinkRefError {
    return value instanceof LinkRefError;
  }
}
