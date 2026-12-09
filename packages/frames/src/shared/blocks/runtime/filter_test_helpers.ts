/** Test helpers for asserting on a `FilterAPI`'s own filter contents. */
import { firstValueFrom } from 'rxjs';
import type { Filter, FilterAPI } from './filter_context.ts';

/** Every filter in scope, own entries plus whatever the parent chain contributes. */
export async function allFilters(api: FilterAPI): Promise<Filter[]> {
  return firstValueFrom(api.allFilters$);
}

export async function ownFilters(api: FilterAPI): Promise<Filter[]> {
  return (await firstValueFrom(api.ownEntries$)).map((entry) => entry.filter);
}
