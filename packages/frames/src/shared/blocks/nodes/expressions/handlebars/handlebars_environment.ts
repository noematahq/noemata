import Handlebars from 'handlebars';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';

/** Handlebars environment with the `format` and `key_of` helpers registered. */
export const templateHandlebars = Handlebars.create();

templateHandlebars.registerHelper(
  'format',
  (value: unknown, name: unknown, options: Handlebars.HelperOptions) => {
    if (typeof name !== 'string') {
      throw new TypeError('format expects a format name as its second argument, such as "number".');
    }
    const hash = options.hash as Record<string, unknown>;
    const format = (Object.keys(hash).length === 0 ? name : { [name]: hash }) as Format;
    const number = formatInput(value);
    return number === null ? '' : getFormatter(format)(number);
  },
);

templateHandlebars.registerHelper('key_of', (value: unknown) => keyOf(value));

/**
 * A lowercase key for `value`: each run of characters other than ASCII
 * letters and digits becomes `_`, without a leading or trailing `_`.
 */
function keyOf(value: unknown): string {
  return typeof value === 'string'
    ? value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
    : '';
}

/** Returns a numeric value or epoch milliseconds for supported date inputs. */
function formatInput(value: unknown): number | null {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && value !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) {
      return number;
    }
    const time = Date.parse(value);
    return Number.isNaN(time) ? null : time;
  }
  return null;
}
