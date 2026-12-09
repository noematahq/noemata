/**
 * The subset of inbound `headers` named in `allowed`, for an upstream fetch.
 *
 * An allowlist, shared by the two relays (the ClickHouse pass-through and the
 * OTLP proxy) so the mechanism can't drift: a client header reaches the other
 * system only if a route names it, and anything else the browser attaches — the
 * session cookie above all — is dropped rather than recorded upstream. The
 * allowlists themselves stay per-route. Repeated headers are relayed in full.
 */
export function pickForwardedHeaders(
  headers: Record<string, string | string[] | undefined>,
  allowed: readonly string[],
): Headers {
  const forwarded = new Headers();
  for (const name of allowed) {
    const value = headers[name];
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        forwarded.append(name, entry);
      }
    } else {
      forwarded.set(name, value);
    }
  }
  return forwarded;
}
