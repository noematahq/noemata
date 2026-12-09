/**
 * Origins whose outgoing HTTP requests get no auto-instrumented client span,
 * because the caller opens its own span around each request — a ClickHouse
 * channel, whose every statement is a `SELECT`/`INSERT` client span carrying
 * the statement and the server's summary. The generic `POST` span the HTTP
 * instrumentation would add duplicates it, and its `http.url` carries the
 * statement's parameters — file paths, hashes, filter values — in full.
 *
 * Refcounted per authority: a process can hold several channels to one
 * address, and the suppression must outlive all but the last.
 */
const suppressedAuthorities = new Map<string, number>();

/** `hostname:port`, with the scheme's default port made explicit. */
function authorityOf(
  hostname: string,
  port: string | number | undefined,
  protocol: string,
): string {
  const resolved =
    port !== undefined && port !== '' ? String(port) : protocol === 'https:' ? '443' : '80';
  // URL.hostname retains IPv6 brackets; Node request options omit them.
  const host =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return `${host.toLowerCase()}:${resolved}`;
}

/**
 * Suppress auto-instrumented client spans for requests to `origin`
 * (`scheme://host[:port]`). Returns a release; the origin stays suppressed
 * until every registration released.
 */
export function suppressOutgoingRequestSpans(origin: string): () => void {
  const url = new URL(origin);
  const authority = authorityOf(url.hostname, url.port, url.protocol);
  suppressedAuthorities.set(authority, (suppressedAuthorities.get(authority) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const remaining = (suppressedAuthorities.get(authority) ?? 1) - 1;
    if (remaining > 0) {
      suppressedAuthorities.set(authority, remaining);
    } else {
      suppressedAuthorities.delete(authority);
    }
  };
}

/**
 * Whether an outgoing request, as Node's `http.request` options describe it,
 * targets a suppressed origin. The shape is `RequestOptions` as
 * `@opentelemetry/instrumentation-http` hands it to `ignoreOutgoingRequestHook`.
 */
export function isSuppressedOutgoingRequest(request: {
  protocol?: string | null;
  host?: string | null;
  hostname?: string | null;
  port?: string | number | null;
}): boolean {
  if (suppressedAuthorities.size === 0) {
    return false;
  }
  const hostname = request.hostname ?? request.host;
  if (!hostname) {
    return false;
  }
  return suppressedAuthorities.has(
    authorityOf(hostname, request.port ?? undefined, request.protocol ?? 'http:'),
  );
}
