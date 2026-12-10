import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { withAbort } from '@noemata/std/abort.ts';

/** An address of the host that no listener could be bound to. */
export interface UnboundAddress {
  address: string;
  error: unknown;
}

export interface RemainingAddressListeners {
  /** The addresses that now accept connections for the server. */
  bound: readonly string[];
  unbound: readonly UnboundAddress[];
  /**
   * Stops accepting connections on the bound addresses. The promise resolves
   * once every connection accepted there has ended; the server ends them when
   * it closes.
   */
  close(): Promise<void>;
}

/**
 * Binds each resolved address of `host` that is absent from `listening` and
 * passes accepted sockets to `server`. Returns addresses that could not be
 * bound in `unbound` and reports later listener errors through `onError`.
 */
export async function listenOnRemainingAddresses(options: {
  server: Server;
  host: string;
  port: number;
  /** The addresses the server already listens on. */
  listening: readonly string[];
  onError(unbound: UnboundAddress): void;
  signal: AbortSignal;
}): Promise<RemainingAddressListeners> {
  const { server, signal } = options;
  const resolved = await withAbort(lookup(options.host, { all: true }), signal);
  const remaining = [...new Set(resolved.map(({ address }) => address))].filter(
    (address) => !options.listening.includes(address),
  );
  const handOver = (socket: Socket) => server.emit('connection', socket);
  const listeners: Server[] = [];
  let closed: Promise<void> | null = null;
  const close = () => {
    // A listener closes once the sockets it accepted have closed.
    closed ??= Promise.all(
      listeners.map((listener) => new Promise((resolve) => listener.close(resolve))),
    ).then(() => undefined);
    return closed;
  };
  server.once('close', () => void close());
  const bound: string[] = [];
  const unbound: UnboundAddress[] = [];
  await Promise.all(
    remaining.map(async (address) => {
      const listener = createServer(handOver);
      try {
        listener.listen({ host: address, port: options.port });
        await once(listener, 'listening', { signal });
      } catch (error) {
        listener.close();
        unbound.push({ address, error });
        return;
      }
      listener.on('error', (error) => options.onError({ address, error }));
      listeners.push(listener);
      bound.push(address);
    }),
  );
  if (signal.aborted) {
    void close();
    signal.throwIfAborted();
  }
  return { bound, unbound, close };
}
