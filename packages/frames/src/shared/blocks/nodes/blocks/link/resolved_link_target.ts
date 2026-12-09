/**
 * A link target resolved to what the router or the file editor consumes.
 *
 * A frame target resolves to a frame id — the store's own currency,
 * the same form `getFrameId()` and the route match produce — so asking
 * whether a link is current is a comparison between two outputs of one encoder
 * rather than between an encoder's output and whatever is in the URL bar.
 *
 * Its own module, with no imports: the app's components read the guard at
 * runtime, and taking a value out of `link_schema.ts` would pull the whole
 * block schema graph along with it and trip its init-order cycle.
 */
export type ResolvedLinkTarget = ResolvedFrameTarget | { url: string } | ResolvedFileTarget;

/** A frame target: a frame id plus the query the link adds. */
export interface ResolvedFrameTarget {
  frame_id: string;
  query?: Record<string, string>;
}

/**
 * A file target, opened in the file editor. `entry` names an entry of the file
 * for a `ref` link, and is `null` for a `file` link.
 */
export interface ResolvedFileTarget {
  file: { path: string; entry: string | null };
}

/** A target that an anchor can address with an `href`. */
export type ResolvedHrefTarget = Exclude<ResolvedLinkTarget, ResolvedFileTarget>;

/** Discriminates the frame arm of {@link ResolvedLinkTarget}. */
export function isResolvedFrameTarget(target: ResolvedLinkTarget): target is ResolvedFrameTarget {
  return 'frame_id' in target;
}

/** Discriminates the file arm of {@link ResolvedLinkTarget}. */
export function isResolvedFileTarget(target: ResolvedLinkTarget): target is ResolvedFileTarget {
  return 'file' in target;
}
