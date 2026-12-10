import type {
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerBase,
} from 'fastify';
import {
  listenOnRemainingAddresses,
  type RemainingAddressListeners,
  type UnboundAddress,
} from './listen_on_remaining_addresses.ts';

/**
 * Starts `root` on `port` of `host`. When a `serverFactory` creates the
 * server, Fastify does not bind every resolved `localhost` address. This
 * function binds the remaining addresses to the same server.
 *
 * `root.close()` stops accepting connections on every address and waits for
 * requests on the added addresses to end before running earlier `onClose`
 * hooks.
 */
export async function listenOnHost<RawServer extends RawServerBase>(
  root: FastifyInstance<
    RawServer,
    RawRequestDefaultExpression<RawServer>,
    RawReplyDefaultExpression<RawServer>
  >,
  options: {
    host: string;
    port: number;
    /** Called for each address of `localhost` that does not accept connections. */
    onUnbound(unbound: UnboundAddress): void;
    signal: AbortSignal;
  },
): Promise<void> {
  const { host, port, onUnbound, signal } = options;
  // Listeners on the other addresses of `localhost`; `null` for any other hostname.
  let remaining: RemainingAddressListeners | null = null;
  // Fastify accepts hooks only before it listens. It closes its own server
  // between `preClose` and the `onClose` hooks, which run last-registered first.
  root.addHook('preClose', async () => {
    void remaining?.close();
  });
  root.addHook('onClose', async () => {
    await remaining?.close();
  });
  await root.listen({ port, host });
  if (host !== 'localhost') {
    return;
  }
  remaining = await listenOnRemainingAddresses({
    server: root.server,
    host,
    port,
    // A string names a pipe, which a server that listens on a port does not have.
    listening: root
      .addresses()
      .flatMap((bound) => (typeof bound === 'string' ? [] : [bound.address])),
    onError: onUnbound,
    signal,
  });
  remaining.unbound.forEach(onUnbound);
}
