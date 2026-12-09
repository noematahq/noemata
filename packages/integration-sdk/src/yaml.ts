import yaml from 'yaml';

/**
 * Create a quoted YAML scalar for collector configuration. Quoting prevents
 * timestamp-like values such as `2006-01-02T15:04:05.000Z` from being parsed as
 * timestamps by the collector's `time_parser`.
 */
export function quotedString(value: string): yaml.Scalar<string> {
  const node = new yaml.Scalar(value);
  node.type = 'QUOTE_DOUBLE';
  return node;
}
