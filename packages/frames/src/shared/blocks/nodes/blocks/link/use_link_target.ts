import { combineLatest, map, of, type Observable } from 'rxjs';
import type { ExpressibleParams } from '@noemata/frames-schema/blocks/nodes/blocks/frame_reference.ts';
import type {
  ResolvedFileTarget,
  ResolvedHrefTarget,
  ResolvedLinkTarget,
} from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import type {
  LinkTargetVariant,
  RowLinkTarget,
} from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { normalizeRowLink } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { encodeFrameIdSegments } from '../../../../store/frame_id.ts';
import { FrameLinkParamError, LinkRefError } from '../../../../store/link_errors.ts';
import { parseEntryRef } from '../../../../catalog/entry_ref.ts';
import {
  findMissingLinkParams,
  getLinkPlaceholders,
  resolveLinkTargetText,
} from '../../../../store/link_target.ts';
import type { AsyncValue } from '../../../runtime/async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useBranchScope } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { resolved } from '../../../runtime/async_value.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { combineLatestOrEmpty } from '../../../util/combine_latest_or_empty.ts';

type Compile = ReturnType<typeof useCompiler>;

/**
 * Resolve each param value. Emits `null` when a param named in `required`
 * resolves empty — a placeholder with no value leaves the target with no route,
 * so the link degrades to plain content instead of pointing at a literal
 * `{Name}` segment. A nullish value for any other param is simply absent from
 * the query string; empty strings pass through unchanged.
 */
function resolveParams(
  params: ExpressibleParams,
  required: ReadonlySet<string>,
  compile: Compile,
  context: ReadableContext,
): Observable<Record<string, string> | null> {
  return resolveParamValues(params, compile, context).pipe(
    map((entries) => requireParams(entries, required)),
  );
}

/** Each param's key and resolved value, in authored order. */
export function resolveParamValues(
  params: ExpressibleParams,
  compile: Compile,
  context: ReadableContext,
): Observable<[string, string | null][]> {
  return combineLatestOrEmpty(
    Object.entries(params).map(([key, value]) =>
      typeof value === 'string'
        ? of([key, value] as [string, string | null])
        : compile<string | null>(key, value, context).pipe(
            map((resolved) => [key, resolved] as [string, string | null]),
          ),
    ),
  );
}

/** The resolved params, or `null` when a param named in `required` is empty. */
function requireParams(
  entries: readonly [string, string | null][],
  required: ReadonlySet<string>,
): Record<string, string> | null {
  return entries.some(([key, value]) => required.has(key) && (value === null || value === ''))
    ? null
    : Object.fromEntries(entries.filter((e): e is [string, string] => e[1] != null));
}

/** A frame target as the router consumes it: a frame id plus any query. */
function frameTarget(frameId: string, query: Record<string, string>): ResolvedLinkTarget {
  return Object.keys(query).length > 0 ? { frame_id: frameId, query } : { frame_id: frameId };
}

/**
 * Resolves a `frame` arm's id and resolved params to a frame target, or `null`
 * when a placeholder's value is empty. Throws {@link FrameLinkParamError} when a
 * placeholder has no param key.
 */
export function frameLinkTarget(
  id: string,
  entries: readonly [string, string | null][],
): ResolvedLinkTarget | null {
  const missing = findMissingLinkParams(
    id,
    entries.map(([key]) => key),
  );
  if (missing.length > 0) {
    throw new FrameLinkParamError(id, missing);
  }
  const resolved = requireParams(entries, new Set(getLinkPlaceholders(id)));
  if (resolved === null) {
    return null;
  }
  // Placeholders become path segments and every other param the query; the
  // store's own resolver owns that split.
  const { segments, query } = resolveLinkTargetText(id, resolved);
  return frameTarget(encodeFrameIdSegments(segments), query);
}

/** Resolves a `file` arm's path to a file target. */
function fileTarget(path: string): ResolvedFileTarget {
  return { file: { path, entry: null } };
}

/**
 * Resolves a `ref` arm's entry ref to a file target. Throws
 * {@link LinkRefError} for a value without a path and a name.
 */
function refTarget(ref: string): ResolvedFileTarget {
  const parsed = parseEntryRef(ref);
  if (parsed === null) {
    throw new LinkRefError(ref);
  }
  return { file: { path: parsed.path, entry: parsed.name } };
}

/**
 * Resolve a {@link LinkTarget} to what the router or the file editor consumes,
 * or `null` when it resolves empty.
 *
 * A frame arm resolves to a frame id, which is what lets a link's
 * current-ness be a comparison in the store's own currency rather than a guess
 * about the URL. Shared by every block that navigates, so they agree on what a
 * frame reference means and on when a target counts as absent.
 *
 * Throws {@link FrameLinkParamError} for a structurally invalid `frame_id` —
 * every `{Name}` placeholder in the id must have a param *key*. A missing key
 * is an authoring error and surfaces as a node error rather than a path with a
 * literal `{Name}` segment. A key whose *value* resolves empty is a data
 * condition, not an authoring error, and yields `null` instead.
 *
 * A `null` input resolves to `null` for blocks with an optional link. A target
 * without a `file` or `ref` arm resolves to a target with an `href`.
 */
export function useLinkTarget(
  target: Exclude<LinkTargetVariant, { type: 'file' | 'ref' }> | null,
): AsyncValue<ResolvedHrefTarget | null>;
export function useLinkTarget(
  target: LinkTargetVariant | null,
): AsyncValue<ResolvedLinkTarget | null>;
export function useLinkTarget(
  target: LinkTargetVariant | null,
): AsyncValue<ResolvedLinkTarget | null> {
  // An absent target takes its own branch, so a block without a link pays for
  // no compiler, context read, or subscription.
  return useBranchScope(target === null ? 'none' : 'link').run(() =>
    target === null ? NO_TARGET : useResolvedLinkTarget(target),
  );
}

const NO_TARGET: AsyncValue<null> = resolved(null);

/**
 * Resolves an authored row link, returning `null` when no link is configured.
 * Normalizes the target once while `link` is unchanged so
 * {@link useLinkTarget} does not recompile it on each render.
 */
export function useRowLinkTarget(
  link: RowLinkTarget | undefined,
): AsyncValue<ResolvedLinkTarget | null> {
  const target = useMemo(() => (link === undefined ? null : normalizeRowLink(link)), [link]);
  return useLinkTarget(target);
}

function useResolvedLinkTarget(target: LinkTargetVariant): AsyncValue<ResolvedLinkTarget | null> {
  const compilationContext = useReadableContext();
  const compile = useCompiler();

  const target$ = useMemo((): Observable<ResolvedLinkTarget | null> => {
    if (target.type === 'frame_id') {
      // Already concrete and already encoded — resolved verbatim.
      const { frame_id: frameId, query } = target.value;
      const id$: Observable<string | null> =
        typeof frameId === 'string'
          ? of(frameId)
          : compile<string | null>('frame_id', frameId, compilationContext);
      return combineLatest([
        id$,
        query === undefined ? of({}) : resolveParams(query, new Set(), compile, compilationContext),
      ]).pipe(
        map(([resolvedId, resolvedQuery]): ResolvedLinkTarget | null =>
          resolvedId === null || resolvedId === '' || resolvedQuery === null
            ? null
            : frameTarget(resolvedId, resolvedQuery),
        ),
        abortableShareReplay(),
      );
    }

    if (target.type === 'route') {
      const { route, params } = target.value;
      // A literal route's missing params are an authoring error raised here, at
      // compile; an expression route's surface when it resolves.
      if (typeof route === 'string') {
        const missing = findMissingLinkParams(route, Object.keys(params ?? {}));
        if (missing.length > 0) {
          throw new FrameLinkParamError(route, missing);
        }
      }
      const id$: Observable<string | null> =
        typeof route === 'string'
          ? of(route)
          : compile<string | null>('route', route, compilationContext);
      const params$ =
        params === undefined ? of([]) : resolveParamValues(params, compile, compilationContext);
      return combineLatest([id$, params$]).pipe(
        map(([resolvedId, entries]) =>
          resolvedId === null || resolvedId === '' ? null : frameLinkTarget(resolvedId, entries),
        ),
        abortableShareReplay(),
      );
    }

    if (target.type === 'file' || target.type === 'ref') {
      const [value, toTarget] =
        target.type === 'file' ? [target.value.path, fileTarget] : [target.value.ref, refTarget];
      const value$: Observable<string | null> =
        typeof value === 'string'
          ? of(value)
          : compile<string | null>(target.type, value, compilationContext);
      return value$.pipe(
        map((resolved) => (resolved === null || resolved === '' ? null : toTarget(resolved))),
        abortableShareReplay(),
      );
    }

    const { url, query } = target.value;
    const url$: Observable<string | null> =
      typeof url === 'string' ? of(url) : compile<string | null>('to', url, compilationContext);

    if (query === undefined) {
      return url$.pipe(
        map((resolved): ResolvedLinkTarget | null =>
          resolved === null || resolved === '' ? null : { url: resolved },
        ),
        abortableShareReplay(),
      );
    }

    return combineLatest([url$, resolveParams(query, new Set(), compile, compilationContext)]).pipe(
      map(([resolvedUrl, resolvedQuery]): ResolvedLinkTarget | null => {
        if (resolvedUrl === null || resolvedUrl === '' || resolvedQuery === null) {
          return null;
        }
        const search = new URLSearchParams(resolvedQuery).toString();
        return { url: search === '' ? resolvedUrl : `${resolvedUrl}?${search}` };
      }),
      abortableShareReplay(),
    );
  }, [target.type, target.value, compile, compilationContext]);

  return useObservable(target$);
}
