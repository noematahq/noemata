/**
 * Shared primitive for the `noemata-overview` skill's generated regions. A skill
 * file interleaves hand-written prose with blocks whose body is regenerated from
 * a source of truth (the docs tree, the frames registry), each fenced by a
 * `BEGIN`/`END` HTML comment marker pair. This replaces the body between one
 * such pair; feature modules (docs hierarchy, block/expression vocabulary) own
 * their markers and rendering and delegate the surgery here.
 */

/** Error thrown when a target skill file lacks an expected generated-region marker pair. */
export class MissingMarkersError extends Error {
  static is(error: unknown): error is MissingMarkersError {
    return error instanceof MissingMarkersError;
  }
}

/**
 * Replaces the content between the `begin` and `end` markers in `content` with
 * `body`, preserving the markers themselves and the surrounding prose. Throws
 * {@link MissingMarkersError} when the pair is absent or out of order.
 */
export function injectBetweenMarkers(
  content: string,
  begin: string,
  end: string,
  body: string,
): string {
  const beginIndex = content.indexOf(begin);
  const endIndex = content.indexOf(end);
  if (beginIndex === -1 || endIndex === -1 || endIndex < beginIndex) {
    throw new MissingMarkersError(`Skill file is missing the ${begin} … ${end} markers.`);
  }
  const before = content.slice(0, beginIndex + begin.length);
  const after = content.slice(endIndex);
  return `${before}\n\n${body}\n\n${after}`;
}
