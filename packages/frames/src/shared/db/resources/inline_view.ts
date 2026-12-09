import type { ViewLevelBody } from '@noemata/frames-schema/view/view_from.ts';

/** An `inline_view` entry of a resources file. */
export interface ResolvedInlineView {
  /** The entry key. */
  key: string;
  /** The name a view table's `from` uses: the authored `name`, or the entry key. */
  name: string;
  /** The query level a view table uses in place of {@link name}. */
  query: ViewLevelBody;
  enabled: boolean;
}
