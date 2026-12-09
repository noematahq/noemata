import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';

type ElementPaginationInput = {
  loading: boolean;
  compact: boolean;
  /** Zero-based index of the displayed page. */
  page: number;
  pageSize: number;
  /** Rows on the displayed page. */
  rowCount: number;
  /** Whether a later page has rows. */
  hasNext: boolean;
  /** Rows across all pages, or `null` when the source pages without a count. */
  total: number | null;
  /** Absent when the page binding is read-only — navigation disables. */
  onPageChange?: StateSetter<number>;
};

export type ElementPagination = {
  '@element/pagination': ElementPaginationInput;
};
