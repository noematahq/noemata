/**
 * Server queue time and upstream response time for a relayed database request,
 * in seconds.
 */
export interface DBProxyTiming {
  /** Time the relayed request waited for a permit on the server's limiter. */
  queueS: number;
  /** Time from dispatch to the database response's headers, excluding {@link queueS}. */
  upstreamS: number;
}

/** The response header {@link DBProxyTiming} travels in (W3C `Server-Timing`). */
export const DB_PROXY_TIMING_HEADER = 'server-timing';

/**
 * `Server-Timing` metric names. Both carry a prefix because a reverse proxy or
 * CDN in front of the server may add entries of its own to the same header.
 */
const QUEUE_METRIC = 'noemata_queue';
const UPSTREAM_METRIC = 'noemata_upstream';

/** Render {@link DBProxyTiming} as a `Server-Timing` value; `dur` is milliseconds. */
export function formatDBProxyTiming(timing: DBProxyTiming): string {
  return [
    `${QUEUE_METRIC};dur=${round(timing.queueS * 1000)}`,
    `${UPSTREAM_METRIC};dur=${round(timing.upstreamS * 1000)}`,
  ].join(', ');
}

/**
 * Parse {@link DBProxyTiming} from response headers. Return `undefined` when
 * neither Noemata timing metric is present. Ignore metrics with other names.
 */
export function parseDBProxyTiming(headers: HeaderBag | undefined): DBProxyTiming | undefined {
  const value = readHeader(headers, DB_PROXY_TIMING_HEADER);
  if (value === undefined) {
    return undefined;
  }
  const queueMs = readMetric(value, QUEUE_METRIC);
  const upstreamMs = readMetric(value, UPSTREAM_METRIC);
  if (queueMs === undefined && upstreamMs === undefined) {
    return undefined;
  }
  return { queueS: (queueMs ?? 0) / 1000, upstreamS: (upstreamMs ?? 0) / 1000 };
}

/**
 * A response's headers however the caller holds them: a browser `fetch`
 * response's string values, or Node's own bag, which also carries numbers and
 * repeats a header as an array.
 */
type HeaderBag = Readonly<Record<string, string | string[] | number | undefined>>;

/** Header lookup by lowercase name; a repeated header joins as one value. */
function readHeader(headers: HeaderBag | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  const raw = key !== undefined ? headers[key] : undefined;
  if (raw === undefined) {
    return undefined;
  }
  const value = Array.isArray(raw) ? raw.join(', ') : String(raw);
  return value === '' ? undefined : value;
}

/** The `dur` of one named metric, in milliseconds. */
function readMetric(value: string, metric: string): number | undefined {
  for (const entry of value.split(',')) {
    const [name, ...params] = entry.split(';').map((part) => part.trim());
    if (name.toLowerCase() !== metric) {
      continue;
    }
    for (const param of params) {
      const [key, raw] = param.split('=').map((part) => part.trim());
      if (key.toLowerCase() !== 'dur') {
        continue;
      }
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
    }
  }
  return undefined;
}

/** Three decimals of a millisecond; finer precision only lengthens the header. */
function round(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}
