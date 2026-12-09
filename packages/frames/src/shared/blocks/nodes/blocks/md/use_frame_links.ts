import { combineLatest, map, of, type Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { isResolvedFrameTarget } from '../link/resolved_link_target.ts';
import { frameLinkTarget, resolveParamValues } from '../link/use_link_target.ts';
import { getLinkPlaceholders } from '../../../../store/link_target.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { FRAME_LINK_SCHEME, markdownFrameLinks, replaceFrameLinks } from './frame_links.ts';

/**
 * Returns `text` with each `frame:` link target resolved to `frame:<frame id>`.
 * Each `{Name}` placeholder reads the value `Name` from `context`. A link
 * whose placeholder is absent from `context` or resolves empty becomes its
 * bare label.
 */
export function useResolvedFrameLinks(text: string, context: ReadableContext): string {
  const compile = useCompiler();
  const targets = useMemo(() => markdownFrameLinks(text), [text]);

  const instances$ = useMemo((): Observable<ReadonlyMap<string, string | null>> => {
    if (targets.length === 0) {
      return of(new Map());
    }
    return combineLatest(
      targets.map((target): Observable<[string, string | null]> => {
        const names = getLinkPlaceholders(target);
        if (names.some((name) => !context.has(name))) {
          return of([target, null]);
        }
        const params = Object.fromEntries(
          names.map((name) => [name, expr('@expr/get_context', name)]),
        );
        return resolveParamValues(params, compile, context).pipe(
          map((entries): [string, string | null] => {
            const resolved = frameLinkTarget(target, entries);
            return [
              target,
              resolved !== null && isResolvedFrameTarget(resolved) ? resolved.frame_id : null,
            ];
          }),
        );
      }),
    ).pipe(
      map((entries) => new Map(entries)),
      abortableShareReplay(),
    );
  }, [targets, compile, context]);

  const instances = useAsyncValue(useObservable(instances$));
  return useMemo(
    () =>
      replaceFrameLinks(text, (target) => {
        const instance = instances.get(target);
        return instance === undefined || instance === null
          ? null
          : `${FRAME_LINK_SCHEME}${instance}`;
      }),
    [text, instances],
  );
}
