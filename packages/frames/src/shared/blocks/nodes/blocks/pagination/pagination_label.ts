import { getNumberFormatter } from '@noemata/format/format_utils.ts';

const formatCount = getNumberFormatter({ decimals: 0, compact: false });

/**
 * The position label of a pagination control: the range of displayed rows,
 * such as `21–30`, or `3` for a one-row page, followed by `of N` when the total
 * is known. An empty page shows `0`.
 */
export function paginationLabel(props: {
  page: number;
  pageSize: number;
  rowCount: number;
  total: number | null;
}): string {
  const { page, pageSize, rowCount, total } = props;
  const first = page * pageSize + 1;
  const last = page * pageSize + rowCount;
  const range =
    rowCount === 0
      ? '0'
      : first === last
        ? formatCount(first)
        : `${formatCount(first)}–${formatCount(last)}`;
  return total === null ? range : `${range} of ${formatCount(total)}`;
}
