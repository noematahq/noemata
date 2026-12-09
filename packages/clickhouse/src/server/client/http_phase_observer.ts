import diagnosticsChannel from 'node:diagnostics_channel';
import type { ClientRequest } from 'node:http';
import type { Socket } from 'node:net';
import { trace, type Attributes, type Span } from '@opentelemetry/api';
import { getMeter, METER_SCOPE_DB, METRIC_HTTP_CLIENT_SOCKET_WAIT } from '@noemata/telemetry';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_HTTP_CONNECT,
  ATTR_NOEMATA_HTTP_DNS,
  ATTR_NOEMATA_HTTP_SOCKET_REUSED,
  ATTR_NOEMATA_HTTP_SOCKET_WAIT,
  ATTR_NOEMATA_HTTP_TLS,
  ATTR_NOEMATA_HTTP_TRANSPORT,
  DB_SYSTEM_CLICKHOUSE,
} from '@noemata/telemetry/semconv';

/**
 * Node publishes this the moment a `ClientRequest` is constructed — before the
 * agent has assigned it a socket, which is what makes the wait measurable.
 */
const AGENT_REQUEST_CREATED = 'http.client.request.created';

/**
 * undici's equivalents. `request:create` → `client:sendHeaders` brackets
 * everything between "the request exists" and "its bytes are going out", and the
 * connect events land inside that window (verified ordering: `create`,
 * `beforeConnect`, `connected`, `sendHeaders`). `sendHeaders` is the only channel
 * carrying both the request and its socket, which is what makes them correlatable.
 */
const UNDICI_REQUEST_CREATE = 'undici:request:create';
const UNDICI_CLIENT_CONNECTED = 'undici:client:connected';
const UNDICI_CLIENT_SEND_HEADERS = 'undici:client:sendHeaders';

const socketWait = getMeter(METER_SCOPE_DB).histogram(METRIC_HTTP_CLIENT_SOCKET_WAIT, {
  description: 'Time an HTTP client request waited for a usable connection',
  unit: 's',
});

/**
 * Origins (`scheme://host:port`) being timed, refcounted. A channel is normally
 * the only observer and there is one per address within a `DBChannels`, but
 * nothing stops two of those existing in a process — the CLI builds its own —
 * and without the count one closing would blind the other.
 */
const observedOrigins = new Map<string, number>();
/** The same set as a Node `Host` header reads, which omits a default port. */
const observedAuthorities = new Set<string>();
let subscribed = false;

/** A `fetch` request seen at creation, awaiting the connection it will go out on. */
interface PendingUndiciRequest {
  span: Span;
  createdAt: number;
}

const pendingUndiciRequests = new WeakMap<object, PendingUndiciRequest>();
/** When each undici connection finished establishing, to tell reuse from a fresh connect. */
const undiciConnectedAt = new WeakMap<Socket, number>();

/**
 * Time the phases a ClickHouse HTTP request spends before it is on the wire, and
 * stamp them on the operation's span. Covers both transports Noemata reaches
 * ClickHouse over: `@clickhouse/client`'s `http.Agent`, and the global `fetch`
 * behind the browser query proxy and external-table uploads.
 *
 * Connection-acquisition time is what hides. On the agent path
 * `@clickhouse/client` dispatches through a pool capped at
 * `max_open_connections` and keeps no queue of its own; on the undici path the
 * per-origin pool is unbounded, so a burst instead pays to establish a
 * connection per request. Either way the span — opened before a connection
 * exists — absorbs the wait and reads as a slow database.
 *
 * Uses `diagnostics_channel` rather than the client's `http_agent` option, which
 * would disable its `max_open_connections`, `keep_alive` and `idle_socket_ttl`
 * handling — and that last one exists because ClickHouse drops idle keep-alive
 * sockets after ~3s, so replacing the agent trades an invisible queue for
 * reused-dead-socket failures. It is also the mechanism the official
 * `instrumentation-undici` uses. Cost is one callback plus a lookup per HTTP
 * request in the process, and a few `once` listeners on matching ones.
 *
 * Returns a teardown; call it when the owning connection or engine closes.
 */
export function observeClickHouseHTTPPhases(hosts: string): () => void {
  const origin = new URL(hosts).origin;
  observedOrigins.set(origin, (observedOrigins.get(origin) ?? 0) + 1);
  refreshAuthorities();
  if (!subscribed) {
    diagnosticsChannel.subscribe(AGENT_REQUEST_CREATED, onAgentRequestCreated);
    diagnosticsChannel.subscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate);
    diagnosticsChannel.subscribe(UNDICI_CLIENT_CONNECTED, onUndiciConnected);
    diagnosticsChannel.subscribe(UNDICI_CLIENT_SEND_HEADERS, onUndiciSendHeaders);
    subscribed = true;
  }

  let released = false;
  return () => {
    // `close()` is not guaranteed to be called once; a second release must not
    // decrement another observer's claim.
    if (released) {
      return;
    }
    released = true;
    const remaining = (observedOrigins.get(origin) ?? 1) - 1;
    if (remaining > 0) {
      observedOrigins.set(origin, remaining);
    } else {
      observedOrigins.delete(origin);
    }
    refreshAuthorities();
    if (observedOrigins.size === 0 && subscribed) {
      diagnosticsChannel.unsubscribe(AGENT_REQUEST_CREATED, onAgentRequestCreated);
      diagnosticsChannel.unsubscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate);
      diagnosticsChannel.unsubscribe(UNDICI_CLIENT_CONNECTED, onUndiciConnected);
      diagnosticsChannel.unsubscribe(UNDICI_CLIENT_SEND_HEADERS, onUndiciSendHeaders);
      subscribed = false;
    }
  };
}

function refreshAuthorities(): void {
  observedAuthorities.clear();
  for (const origin of observedOrigins.keys()) {
    const url = new URL(origin);
    observedAuthorities.add(url.port ? `${url.hostname}:${url.port}` : url.hostname);
  }
}

/** Metric dimensions: the transport, and whether the connection was already open. */
function waitAttributes(transport: 'agent' | 'undici', reused: boolean): Attributes {
  return {
    [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE,
    [ATTR_NOEMATA_HTTP_TRANSPORT]: transport,
    [ATTR_NOEMATA_HTTP_SOCKET_REUSED]: reused,
  };
}

function onAgentRequestCreated(message: unknown): void {
  const request = (message as { request?: ClientRequest }).request;
  if (!request) {
    return;
  }
  // Every HTTP request in the process reaches here — including OTLP exports, so
  // the authority filter is what keeps telemetry from instrumenting itself.
  const host = request.getHeader('host');
  if (typeof host !== 'string' || !observedAuthorities.has(host)) {
    return;
  }
  const span = trace.getActiveSpan();
  if (!span?.isRecording()) {
    return;
  }

  const createdAt = performance.now();
  request.once('socket', (socket: Socket) => {
    const assignedAt = performance.now();
    const waited = (assignedAt - createdAt) / 1000;
    // A pooled socket arrives already connected, so no further phase will fire.
    // That is also the common case — it is what keep-alive buys, and what makes a
    // long wait mean contention rather than a slow connect.
    const reused = !socket.connecting;
    socketWait.record(waited, waitAttributes('agent', reused));
    if (!span.isRecording()) {
      return;
    }
    span.setAttribute(ATTR_NOEMATA_HTTP_SOCKET_WAIT, waited);
    span.setAttribute(ATTR_NOEMATA_HTTP_TRANSPORT, 'agent');
    span.setAttribute(ATTR_NOEMATA_HTTP_SOCKET_REUSED, reused);
    if (reused) {
      return;
    }
    // Register only phases that can fire, and drop the one that may not: a
    // listener that never runs holds its closure — and through it a span already
    // ended, carrying the query text — until the socket is destroyed.
    const onLookup = (): void => stampPhase(span, ATTR_NOEMATA_HTTP_DNS, assignedAt);
    socket.once('lookup', onLookup);
    socket.once('connect', () => {
      // An address literal resolves nothing, so `lookup` never comes.
      socket.removeListener('lookup', onLookup);
      stampPhase(span, ATTR_NOEMATA_HTTP_CONNECT, assignedAt);
    });
    if (request.protocol === 'https:') {
      socket.once('secureConnect', () => stampPhase(span, ATTR_NOEMATA_HTTP_TLS, assignedAt));
    }
  });
}

function onUndiciRequestCreate(message: unknown): void {
  const request = (message as { request?: { origin?: unknown } }).request;
  if (!request || typeof request.origin !== 'string' || !observedOrigins.has(request.origin)) {
    return;
  }
  const span = trace.getActiveSpan();
  if (!span?.isRecording()) {
    return;
  }
  pendingUndiciRequests.set(request, { span, createdAt: performance.now() });
}

function onUndiciConnected(message: unknown): void {
  const socket = (message as { socket?: Socket }).socket;
  if (socket) {
    undiciConnectedAt.set(socket, performance.now());
  }
}

function onUndiciSendHeaders(message: unknown): void {
  const { request, socket } = message as { request?: object; socket?: Socket };
  if (!request) {
    return;
  }
  const pending = pendingUndiciRequests.get(request);
  if (!pending) {
    return;
  }
  pendingUndiciRequests.delete(request);

  const waited = (performance.now() - pending.createdAt) / 1000;
  const connectedAt = socket ? undiciConnectedAt.get(socket) : undefined;
  // Fresh only if this connection finished establishing after the request
  // existed; anything older was already in the pool. An unknown socket predates
  // the subscription, so it was open too.
  const reused = connectedAt === undefined || connectedAt < pending.createdAt;
  socketWait.record(waited, waitAttributes('undici', reused));
  if (!pending.span.isRecording()) {
    return;
  }
  pending.span.setAttribute(ATTR_NOEMATA_HTTP_SOCKET_WAIT, waited);
  pending.span.setAttribute(ATTR_NOEMATA_HTTP_TRANSPORT, 'undici');
  pending.span.setAttribute(ATTR_NOEMATA_HTTP_SOCKET_REUSED, reused);
}

/** Seconds from socket assignment to now — see the phase attributes on why. */
function stampPhase(span: Span, attribute: string, assignedAt: number): void {
  // These fire after the request settles on an aborted or errored path, by which
  // point the operation's span has ended.
  if (span.isRecording()) {
    span.setAttribute(attribute, (performance.now() - assignedAt) / 1000);
  }
}
